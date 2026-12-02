#!/usr/bin/env ruby
# Extracts the Victoria 3 tech tree, every country's 1836 starting techs,
# armies, units, buildings and resources straight out of a local game
# install, into vic3/ (data.json, economy.json, map.json and PNG images) for
# index.html. Re-run after a game patch, then ./deploy.sh.
#
#   ruby extract.rb                      # default Steam install on macOS
#   ruby extract.rb "/path/to/Victoria 3/game"
#
# Needs ImageMagick (`magick`) for the images. The output is generated from
# Paradox's game files, so it's git-ignored and never committed.
require "json"
require "pathname"
require "set"
require "time"

# Game files are UTF-8 (names like "Württemberg"); don't depend on the shell's locale.
Encoding.default_external = Encoding::UTF_8

require_relative "vic3_script"
require_relative "coa_rules"

class Vic3Extractor
  CATEGORIES = %w[production military society].freeze
  UNLOCK_DIRS = {
    "buildings" => "Building", "production_methods" => "Production method",
    "laws" => "Law", "combat_unit_types" => "Unit", "ship_types" => "Ship",
    "ship_modifications" => "Ship modification", "mobilization_options" => "Mobilization option",
    "decrees" => "Decree", "diplomatic_actions" => "Diplomatic action", "parties" => "Party"
  }.freeze

  def initialize(game_dir, out_dir)
    @game = Pathname(game_dir)
    @out = Pathname(out_dir)
    raise "No Victoria 3 game dir at #{@game}" unless @game.join("common/technology").directory?
  end

  def call
    techs = extract_techs
    add_unlocks(techs)
    techs.each_value { |t| t[:unlocks].uniq! }
    countries = extract_countries(techs)
    add_armies(countries)
    add_barracks_armies(countries)
    icons = write_icons(techs)
    units, ships, mobilization = extract_units, extract_ships, extract_mobilization
    law_groups, laws = extract_laws(countries)
    use_dynamic_names(countries)

    data = {
      generated_at: Time.now.utc.iso8601,
      game_version: game_version,
      eras: techs.values.map { |t| t[:era] }.uniq.sort,
      categories: CATEGORIES,
      research: research_rules,
      # For loaded saves: every tag's name (Germany, formed later, isn't one
      # of the 1836 countries) and every state's region.
      # Placeholder tags for countries created in play (D01, D09, ...) have no
      # name; the page names those after their capital instead.
      country_names: country_definitions.keys.filter_map { |tag| (name = text(tag)) && [tag, name] }.to_h,
      state_regions: state_region,
      goods: extract_goods,
      treaty_articles: files("treaty_articles").flat_map { |f| read(f) }.select { |_, _, b| b.is_a?(Array) }.to_h { |id, _, _| [id, text(id) || humanize(id)] },
      treaties: extract_treaties,
      techs: techs.values.map { |t| t.except(:texture, :researchable).merge(icon: icons[t[:id]]) },
      units: units,
      ships: ships,
      mobilization: mobilization,
      law_groups: law_groups,
      laws: laws,
      countries: countries.values.select { |c| c[:exists] }.map { |c| c.except(:exists) }
    }
    @out.mkpath
    @out.join("data.json").write(JSON.generate(data))
    write_links(data[:countries])
    economy = extract_economy(data[:countries].map { |c| c[:tag] }.to_set)
    @out.join("economy.json").write(JSON.generate(economy))
    pieces = write_map(data[:countries].map { |c| c[:tag] }.to_set)
    puts "Wrote #{data[:techs].size} techs, #{units.size} units, #{ships.size} ships, #{mobilization.size} mobilization options, " \
         "#{laws.size} laws, #{data[:countries].size} countries, #{economy[:buildings].size} building types, " \
         "a map of #{pieces} state pieces to #{@out}"
  end

  # Country name -> tag, for other pages that mention countries by name and want to link here
  # (paradox-scores does this for achievement texts). Aliases cover how texts say a name.
  LINK_ALIASES = { "USA" => "USA", "Ottoman Empire" => "TUR", "Great Qing" => "CHI", "British India Company" => "BIC", "Sikh Empire" => "PAN", "Poland" => "POL" }.freeze

  def write_links(countries)
    tags = countries.map { |c| c[:tag] }.to_set
    names = countries.to_h { |c| [c[:name], [c[:tag]]] }
    LINK_ALIASES.each { |name, tag| names[name] = [tag] if tags.include?(tag) }
    @out.join("links.json").write(JSON.generate(route: "#%s", names: names))
  end

  private

  # e.g. "1.13.11", from the launcher's settings next to the game dir.
  def game_version
    JSON.parse(File.read(@game.parent.join("launcher/launcher-settings.json")))["rawVersion"]
  rescue Errno::ENOENT, JSON::ParserError
    nil
  end

  def read(path) = Vic3Script.parse(File.read(path, encoding: "UTF-8"))
  def files(dir) = Dir[@game.join("common", dir, "*.txt")].sort

  def loc
    @loc ||= Dir[@game.join("localization/english/**/*_l_english.yml")].each_with_object({}) do |path, h|
      File.foreach(path, encoding: "UTF-8") do |line|
        # Most files indent entries by a space, a few don't -- accept both.
        h[$1] ||= $2 if line =~ /\A\s*([\w.\-]+):\d*\s+"(.*)"\s*(?:#.*)?\z/
      end
    end
  end

  # Resolves $other_key$ references and drops the game's inline markup
  # ([Concept(...)] calls, #b ...#! styling, @icon! glyphs).
  def text(key, depth = 0)
    raw = loc[key]
    return nil unless raw
    raw = raw.gsub(/\$([\w.\-]+)(?:\|[^$]*)?\$/) { depth < 5 ? (text($1, depth + 1) || $1) : $1 }
    raw = raw.gsub(/\[Concept\('[^']*',\s*'([^']*)'\)\]/) { $1 }
             .gsub(/\[concept_(\w+)\]/) { text("concept_#{$1}", depth + 1) || $1.tr("_", " ") }
             .gsub(/\[[^\]]*\]/, "")
             .gsub(/#\w+\s?|#!/, "").gsub(/@\w+!/, "").gsub("\\n", "\n")
    raw.strip
  end

  def humanize(id) = id.sub(/\A(pm|law|building|combat_unit_type|ship_type)_/, "").tr("_", " ").capitalize

  # Everything needed to estimate research time: base cost per era, the
  # innovation every country gets for free, and the extra cost the game
  # charges for researching past techs you're missing from earlier eras.
  def research_rules
    base = Vic3Script.value(read(@game.join("common/static_modifiers/00_code_static_modifiers.txt")), "base_values")
    penalty = File.read(@game.join("common/defines/00_defines.txt"), encoding: "UTF-8")[/TECH_AHEAD_OF_TIME_PENALTY_FACTOR\s*=\s*([\d.]+)/, 1]
    {
      era_cost: files("technology/eras").flat_map { |f| read(f) }.to_h { |era, _, body| [era, Vic3Script.value(body, "technology_cost").to_i] },
      base_innovation: Vic3Script.value(base, "country_weekly_innovation_add").to_f,
      ahead_of_time_penalty: penalty.to_f
    }
  end

  def extract_techs
    files("technology/technologies").flat_map { |f| read(f) }.each_with_object({}) do |(id, _, body), techs|
      next unless body.is_a?(Array)
      modifiers = (Vic3Script.value(body, "modifier") || []).filter_map do |key, _, value|
        next unless key && value.is_a?(String)
        { key: key, name: text(key) || humanize(key), value: value.to_f }
      end
      techs[id] = {
        id: id,
        name: text(id) || humanize(id),
        desc: text("#{id}_desc"),
        era: Vic3Script.value(body, "era"),
        category: Vic3Script.value(body, "category"),
        texture: Vic3Script.value(body, "texture"),
        requires: Vic3Script.list(Vic3Script.value(body, "unlocking_technologies")),
        modifiers: modifiers,
        unlocks: [],
        researchable: Vic3Script.value(body, "can_research") != "no"
      }
    end
  end

  def add_unlocks(techs)
    UNLOCK_DIRS.each do |dir, kind|
      files(dir).flat_map { |f| read(f) }.each do |id, _, body|
        next unless body.is_a?(Array)
        Vic3Script.list(Vic3Script.value(body, "unlocking_technologies")).each do |tech|
          techs[tech]&.dig(:unlocks)&.push({ kind: kind, name: text(id) || humanize(id) })
        end
      end
    end
  end

  def extract_countries(techs)
    # A starting package's whole era leaves out techs nobody can research (Sericulture): those are only given by name.
    by_era = techs.values.select { |t| t[:researchable] }.group_by { |t| t[:era] }.transform_values { |ts| ts.map { |t| t[:id] } }
    tiers = read(@game.join("common/scripted_effects/00_starting_inventions.txt")).to_h do |name, _, body|
      ids = []
      Vic3Script.walk(body) do |k, v|
        ids.concat(by_era.fetch(v, [])) if k == "add_era_researched"
        ids << v if k == "add_technology_researched"
      end
      [name, ids]
    end

    owners = Dir[@game.join("common/history/states/*.txt")].flat_map { |f| File.read(f, encoding: "UTF-8").scan(/country\s*=\s*c:(\w+)/).flatten }.to_set
    countries = Hash.new do |h, tag|
      h[tag] = { tag: tag, name: text(tag) || tag, exists: owners.include?(tag),
                 tier: nil, techs: [], region: nil, army: {}, navy: {} }
    end

    Dir[@game.join("common/history/countries/*.txt")].sort.each do |f|
      read(f).each do |_, _, top|
        next unless top.is_a?(Array)
        top.each do |scope, _, body|
          next unless scope&.start_with?("c:") && body.is_a?(Array)
          country = countries[scope.delete_prefix("c:")]
          Vic3Script.walk(body) do |k, v|
            if (m = k&.match(/\Aeffect_starting_technology_tier_(\d+)_tech\z/))
              country[:tier] = m[1].to_i
              country[:techs].concat(tiers.fetch(k, []))
            elsif k == "add_technology_researched"
              country[:techs] << v
            end
          end
        end
      end
    end
    countries.each_value { |c| c[:techs] = c[:techs].uniq.select { |t| techs.key?(t) } }
    owners.each { |tag| countries[tag] }
    country_regions.each { |tag, region| countries[tag][:region] = region }
    countries
  end

  # map_data/state_regions/NN_<name>.txt -> the region the page groups by.
  MAP_REGIONS = {
    "west_europe" => "europe", "south_europe" => "europe", "east_europe" => "europe", "russia" => "asia",
    "north_africa" => "north_africa", "subsaharan_africa" => "subsaharan_africa", "middle_east" => "middle_east",
    "north_america" => "north_america", "central_america" => "north_america", "south_america" => "south_america",
    "central_asia" => "asia", "india" => "india", "east_asia" => "asia", "indonesia" => "asia", "siberia" => "asia",
    "australasia" => "oceania"
  }.freeze

  # Each country's region is where its capital is (country_definitions),
  # falling back to wherever most of its 1836 provinces are. Not by majority
  # alone: that puts Britain in North America and Russia in Asia. (Regions
  # used to come from which army-formation file mentions a country, which
  # left every country without a starting army -- Switzerland, most of the
  # world -- with no region at all, so the page never listed them.)
  def country_regions
    provinces = Hash.new { |h, tag| h[tag] = Hash.new(0) }
    read(@game.join("common/history/states/00_states.txt")).each do |_, _, top|
      next unless top.is_a?(Array)
      top.each do |state, _, body|
        region = state_region[state.to_s.delete_prefix("s:")] or next
        Vic3Script.values(body, "create_state").each do |cs|
          tag = Vic3Script.value(cs, "country")&.delete_prefix("c:") or next
          provinces[tag][region] += Vic3Script.list(Vic3Script.value(cs, "owned_provinces")).size
        end
      end
    end
    capitals = country_definitions.transform_values { |body| state_region[Vic3Script.value(body, "capital")] }
    provinces.to_h { |tag, by_region| [tag, capitals[tag] || by_region.max_by(&:last).first] }
  end

  # STATE_X -> page region. The "russia" map file also holds Central Asia and
  # Siberia, so Europe is whatever the game's own European strategic regions
  # cover (which do include European Russia and the Caucasus). Also shipped
  # in data.json, so a loaded save can place countries by their capital.
  def state_region
    @state_region ||= begin
      regions = Dir[@game.join("map_data/state_regions/*.txt")].each_with_object({}) do |f, h|
        region = MAP_REGIONS[File.basename(f, ".txt").sub(/\A\d+_/, "")] or next
        read(f).each { |id, _, _| h[id] = region }
      end
      read(@game.join("common/strategic_regions/europe_strategic_regions.txt")).each do |_, _, body|
        Vic3Script.list(Vic3Script.value(body, "states")).each { |id| regions[id] = "europe" } if body.is_a?(Array)
      end
      regions
    end
  end

  # Every good in the game's own order, which is also the order a save's
  # world-market price history uses -- minus the goods that never reach the
  # world market (local ones like services, and untradeable gold), which is
  # what `market_index` accounts for.
  def extract_goods
    index = -1
    read(@game.join("common/goods/00_goods.txt")).filter_map do |id, _, body|
      next unless body.is_a?(Array)
      tradeable = Vic3Script.value(body, "local") != "yes" && Vic3Script.value(body, "tradeable") != "no"
      index += 1 if tradeable
      {
        id: id, name: text(id) || humanize(id), cost: Vic3Script.value(body, "cost").to_f,
        # Units moved per "trade" on the world market (game default 10) -- a
        # state's trade flows count trades, so flow x this = goods moved.
        traded_quantity: (Vic3Script.value(body, "traded_quantity") || 10).to_f,
        category: Vic3Script.value(body, "category"), icon: image(Vic3Script.value(body, "texture"), "goods", 64),
        market_index: tradeable ? index : nil
      }
    end
  end

  # Treaties in force at the 1836 start (common/history/treaties). Some are
  # written twice, `if = { limit = { has_dlc_feature = ... } }` with a richer
  # version and `else` without; like the rest of the data, take the DLC one.
  def extract_treaties
    treaties = []
    collect = lambda do |block|
      block.each do |k, _, v|
        next unless v.is_a?(Array)
        case k
        when "create_treaty" then treaties << treaty(v)
        when "if", "TREATIES" then collect.(v)
        end
      end
    end
    collect.(read(@game.join("common/history/treaties/00_historical_treaties.txt")))
    treaties
  end

  def treaty(body)
    tag = ->(v) { v&.delete_prefix("c:") }
    articles = Vic3Script.value(body, "articles_to_create").to_a.filter_map do |_, _, a|
      next unless a.is_a?(Array)
      inputs = Vic3Script.value(a, "inputs").to_a.flat_map { |_, _, i| i.is_a?(Array) ? i : [] }
      {
        article: Vic3Script.value(a, "article"),
        source: tag.(Vic3Script.value(a, "source_country")), target: tag.(Vic3Script.value(a, "target_country")),
        goods: Vic3Script.value(inputs, "goods")&.delete_prefix("g:"),
        quantity: Vic3Script.value(inputs, "quantity")&.to_f,
        state: Vic3Script.value(inputs, "state")&.[](/s:(STATE_\w+)/, 1)
      }.compact
    end
    {
      name: text(Vic3Script.value(body, "name").to_s) || "Treaty",
      countries: [tag.(Vic3Script.value(body, "first_country")), tag.(Vic3Script.value(body, "second_country"))],
      since: Vic3Script.value(body, "entered_into_force_on"),
      years: Vic3Script.value(Vic3Script.value(body, "binding_period").to_a, "years")&.to_i,
      articles: articles
    }
  end

  # The game names a country by what it is at the start: TUR is "Turkey" in the files, but a monarchy of that
  # tag is the Ottoman Empire, CHI under a Manchu monarchy the Great Qing, KOR the Joseon. (common/dynamic_country_names)
  # The names we keep as the game's plain ones: the Hudson's Bay Company is called that in the game's list, not
  # Rupert's Land, and the Lakota stay the Lakota. The USA is shortened so it fits a list row.
  KEEP_PLAIN_NAME = %w[HBC LKT PNI].freeze
  NAME_OVERRIDES = { "USA" => "USA" }.freeze

  def use_dynamic_names(countries)
    rules = CoaRules.new(@game, countries.keys.to_set)
    facts = countries.select { |_, c| c[:exists] }.to_h do |tag, c|
      cultures = Vic3Script.list(Vic3Script.value(country_definitions[tag] || [], "cultures"))
      [ tag, CoaRules::Facts.new(tag: tag, laws: c[:laws].to_set, cultures: cultures.to_set) ]
    end
    rules.all_facts = facts
    changed = []
    unsure = []
    facts.each do |tag, f|
      c = countries[tag]
      if NAME_OVERRIDES.key?(tag)
        c[:name] = NAME_OVERRIDES[tag]
        next
      end
      next if KEEP_PLAIN_NAME.include?(tag)

      unsure << tag if rules.dynamic_name_unsure?(f)
      name_key, _adjective, overlord = rules.dynamic_name(f)
      name = name_key && text(name_key)
      name = "#{text("#{overlord}_ADJ")} #{name}" if name && overlord && text("#{overlord}_ADJ")
      next unless name && name != c[:name]

      changed << "#{c[:name]} -> #{name}"
      c[:name] = name
    end
    puts "Dynamic names used for #{changed.size} countries (#{changed.first(8).join(', ')}...)"
    puts "Names the rules can't fully judge (check these by hand): #{unsure.join(', ')}" if unsure.any?
  end

  def country_definitions
    @country_definitions ||= files("country_definitions").flat_map { |f| read(f) }.select { |_, _, b| b.is_a?(Array) }.to_h { |tag, _, body| [tag, body] }
  end

  def add_armies(countries)
    unit_group = {}
    read(@game.join("common/combat_unit_types/00_land_combat_unit_types.txt")).each do |id, _, body|
      unit_group[id] = Vic3Script.value(body, "group")&.delete_prefix("combat_unit_group_") if body.is_a?(Array)
    end

    Dir[@game.join("common/history/military_formations/*.txt")].sort.each do |f|
      region = File.basename(f, ".txt")[/\A\d+_military_formations_(\w+)\z/, 1]
      next if region.nil? || region == "example"
      read(f).each do |_, _, top|
        next unless top.is_a?(Array)
        top.each do |scope, _, body|
          next unless scope&.start_with?("c:") && body.is_a?(Array)
          country = countries[scope.delete_prefix("c:")]
          country[:region] ||= region # only if its states didn't place it -- see country_regions
          Vic3Script.walk(body) do |k, v|
            next unless v.is_a?(Array)
            type = Vic3Script.value(v, "type")
            if k == "combat_unit" && type
              id = type.delete_prefix("unit_type:")
              entry = country[:army][id] ||= { name: text(id) || humanize(id), group: unit_group[id], count: 0 }
              entry[:count] += (Vic3Script.value(v, "count") || 1).to_i
            elsif (k == "ship" || k == "create_ship") && type
              id = type.delete_prefix("ship_type:")
              entry = country[:navy][id] ||= { name: text(id) || humanize(id), count: 0 }
              entry[:count] += (Vic3Script.value(v, "count") || 1).to_i
            end
          end
        end
      end
    end
  end

  # A country with no formations in the history files starts with one battalion per level of its barracks in
  # common/history/buildings instead: Line Infantry if it has that tech, otherwise Irregular Infantry. Checked
  # against a save from the first day of 1.15: all 128 such countries match, in number and type.
  def add_barracks_armies(countries)
    files("history/buildings").flat_map { |f| read(f) }.each do |_, _, top|
      next unless top.is_a?(Array)
      top.each do |state, _, owners|
        next unless state&.start_with?("s:") && owners.is_a?(Array)
        owners.each do |owner, _, body|
          next unless owner&.start_with?("region_state:") && body.is_a?(Array)
          country = countries[owner.delete_prefix("region_state:")]
          next unless country[:exists] && country[:army].values.none? { |unit| !unit[:from_barracks] }
          Vic3Script.walk(body) do |k, v|
            next unless k == "create_building" && v.is_a?(Array) && Vic3Script.value(v, "building") == "building_barrack"
            levels = 0
            Vic3Script.walk(Vic3Script.value(v, "add_ownership") || []) { |lk, lv| levels += lv.to_i if lk == "levels" }
            id = country[:techs].include?("line_infantry") ? "combat_unit_type_line_infantry" : "combat_unit_type_irregular_infantry"
            entry = country[:army][id] ||= { name: text(id) || humanize(id), group: "infantry", count: 0, from_barracks: true }
            entry[:count] += levels
          end
        end
      end
    end
    countries.each_value { |c| c[:army].each_value { |unit| unit.delete(:from_barracks) } }
  end

  def write_icons(techs)
    techs.values.each_with_object({}) do |tech, icons|
      icon = image(tech[:texture], "icons", 96)
      icons[tech[:id]] = icon if icon
    end
  end

  # A game texture -> PNG under public/vic3/<subdir>, at most `size` px on
  # its longest side (never upscaled), via ImageMagick -- macOS `sips`
  # garbles the uncompressed DDS the ship silhouettes use. Skipped when
  # already converted.
  # Returns the path relative to public/vic3, or nil if the game lacks it.
  def image(texture, subdir, size)
    src = texture && @game.join(texture)
    return nil unless src&.exist?
    dir = @out.join(subdir)
    dir.mkpath
    name = "#{File.basename(texture, '.*')}.png"
    dest = dir.join(name)
    system("magick", src.to_s, "-resize", "#{size}x#{size}>", dest.to_s, exception: true) unless dest.exist?
    "#{subdir}/#{name}"
  end

  # `modifier = { key = value ... }` -> [{ key:, name:, value: }], same shape
  # as a tech's own modifiers, so the page formats them all one way.
  def modifiers(block)
    (block || []).filter_map do |key, _, value|
      next unless key && value.is_a?(String) && value.match?(/\A-?[\d.]+\z/)
      { key: key, name: modifier_name(key), value: value.to_f }
    end
  end

  # Battle-condition modifiers localize through a runtime GetBattleCondition
  # call the page can't run, so name them from the condition itself.
  def modifier_name(key)
    if (condition = key[/\Acharacter_battle_condition_(\w+)_mult\z/, 1])
      "#{text("battle_condition_#{condition}") || humanize(condition)} chance"
    else
      text(key) || humanize(key)
    end
  end

  # `goods_input_small_arms_add = 1` -> { name: "Small Arms", value: 1.0 }
  def goods(block)
    (block || []).filter_map do |key, _, value|
      good = key&.[](/\Agoods_input_(\w+)_add\z/, 1)
      { name: text(good) || humanize(good), value: value.to_f } if good
    end
  end

  def technologies_in(block)
    ids = []
    Vic3Script.walk(block || []) { |k, v| ids << v if k == "has_technology_researched" }
    ids.uniq
  end

  # Land units in definition order, which the game keeps oldest-first per
  # group ("the system will determine the default unit type ... by the last
  # defined unit type that it can build").
  def extract_units
    read(@game.join("common/combat_unit_types/00_land_combat_unit_types.txt")).filter_map do |id, _, body|
      next unless body.is_a?(Array)
      fallback = Vic3Script.values(body, "combat_unit_image").find { |img| !Vic3Script.value(img, "trigger") }
      group = Vic3Script.value(body, "group")
      {
        id: id,
        name: text(id) || humanize(id),
        group: group&.delete_prefix("combat_unit_group_"),
        group_name: text(group) || humanize(group.to_s),
        requires: Vic3Script.list(Vic3Script.value(body, "unlocking_technologies")),
        manpower: Vic3Script.value(body, "max_manpower").to_i,
        stats: modifiers(Vic3Script.value(body, "battle_modifier")),
        upkeep: goods(Vic3Script.value(body, "upkeep_modifier")),
        upgrades: Vic3Script.list(Vic3Script.value(body, "upgrades")),
        image: image(fallback && Vic3Script.value(fallback, "texture"), "units", 360)
      }
    end
  end

  def extract_ships
    read(@game.join("common/ship_types/00_ship_types.txt")).filter_map do |id, _, body|
      next unless body.is_a?(Array)
      group = Vic3Script.value(body, "ship_group")
      {
        id: id,
        name: text(id) || humanize(id),
        group: group&.delete_prefix("ship_group_"),
        group_name: text(group) || humanize(group.to_s),
        requires: Vic3Script.list(Vic3Script.value(body, "unlocking_technologies")),
        obsolete_with: technologies_in(Vic3Script.value(body, "is_obsolete")),
        very_obsolete_with: technologies_in(Vic3Script.value(body, "is_very_obsolete")),
        stats: modifiers(Vic3Script.value(body, "modifier")).reject { |m| m[:key].start_with?("ship_battle_against_") },
        construction: goods(Vic3Script.value(body, "construction_goods")),
        materiel: goods(Vic3Script.value(body, "materiel_goods")),
        image: image(Vic3Script.value(body, "profile_texture"), "ships", 360)
      }
    end
  end

  # Top-level building group -> the sector the page groups buildings by.
  SECTORS = {
    "bg_manufacturing" => "industry", "bg_agriculture" => "agriculture", "bg_ranching" => "agriculture",
    "bg_plantations" => "agriculture", "bg_extraction" => "extraction", "bg_infrastructure" => "infrastructure",
    "bg_government" => "government", "bg_military" => "military", "bg_service" => "urban", "bg_urban_facilities" => "urban"
  }.freeze

  # 1836 buildings per country and state (common/history/buildings), plus
  # each state's resource potential (map_data/state_regions). Written to its
  # own economy.json, which the page only loads when that tab is opened.
  #
  # A state region can be split between countries; its arable land and
  # resource caps are shared by the whole region in-game, so each owner is
  # credited with its share of the region's provinces -- an approximation.
  def extract_economy(tags)
    parents = read(@game.join("common/building_groups/00_building_groups.txt")).to_h { |id, _, body| [id, Vic3Script.value(body, "parent_group")] }
    sector_of = ->(group) { group = parents[group] while group && !SECTORS.key?(group) && parents[group]; SECTORS[group] }

    building_defs = files("buildings").flat_map { |f| read(f) }.select { |_, _, body| body.is_a?(Array) }.to_h do |id, _, body|
      [id, { group: Vic3Script.value(body, "building_group"), icon: Vic3Script.value(body, "icon") }]
    end

    regions = Dir[@game.join("map_data/state_regions/*.txt")].sort.flat_map { |f| read(f) }.select { |_, _, b| b.is_a?(Array) }.to_h do |id, _, body|
      discoverable = Vic3Script.values(body, "resource").to_h do |r|
        [Vic3Script.value(r, "type"), { discovered: Vic3Script.value(r, "discovered_amount").to_f, undiscovered: Vic3Script.value(r, "undiscovered_amount").to_f }]
      end
      [id, {
        provinces: Vic3Script.list(Vic3Script.value(body, "provinces")).size,
        arable_land: Vic3Script.value(body, "arable_land").to_f,
        arable: Vic3Script.list(Vic3Script.value(body, "arable_resources")),
        capped: (Vic3Script.value(body, "capped_resources") || []).to_h { |k, _, v| [k, v.to_f] },
        discoverable: discoverable
      }]
    end

    # [state, country] -> { building => levels }
    built = Hash.new { |h, k| h[k] = Hash.new(0) }
    files("history/buildings").flat_map { |f| read(f) }.each do |_, _, top|
      next unless top.is_a?(Array)
      top.each do |state, _, owners|
        next unless state&.start_with?("s:") && owners.is_a?(Array)
        owners.each do |owner, _, body|
          next unless owner&.start_with?("region_state:") && body.is_a?(Array)
          key = [state.delete_prefix("s:"), owner.delete_prefix("region_state:")]
          Vic3Script.walk(body) do |k, v|
            next unless k == "create_building" && v.is_a?(Array)
            levels = Vic3Script.value(v, "level").to_i
            if levels.zero?
              Vic3Script.walk(Vic3Script.value(v, "add_ownership") || []) { |lk, lv| levels += lv.to_i if lk == "levels" }
            end
            built[key][Vic3Script.value(v, "building")] += levels
          end
        end
      end
    end

    countries = Hash.new { |h, tag| h[tag] = { states: [] } }
    read(@game.join("common/history/states/00_states.txt")).each do |_, _, top|
      next unless top.is_a?(Array)
      top.each do |state, _, body|
        next unless state&.start_with?("s:") && body.is_a?(Array)
        id = state.delete_prefix("s:")
        region = regions[id] or next
        Vic3Script.values(body, "create_state").each do |cs|
          tag = Vic3Script.value(cs, "country")&.delete_prefix("c:")
          next unless tags.include?(tag)
          share = region[:provinces].zero? ? 1.0 : [Vic3Script.list(Vic3Script.value(cs, "owned_provinces")).size.to_f / region[:provinces], 1.0].min
          countries[tag][:states] << {
            id: id, name: text(id) || humanize(id.delete_prefix("STATE_")), share: share.round(3),
            arable_land: region[:arable_land], arable: region[:arable], capped: region[:capped],
            discoverable: region[:discoverable], buildings: built[[id, tag]].reject { |_, n| n.zero? }
          }
        end
      end
    end

    # Every building type, not just the ones standing in 1836 -- a loaded
    # save has power plants, motor industries and so on. Left out: military
    # buildings (most starting barracks come from the army formations rather
    # than these files -- Prussia would show 2 levels for 128 battalions --
    # and the Armies tab covers the military anyway) and subsistence farms
    # (every rural state has them; they'd swamp agriculture in a save).
    # Monuments sit in a group with no parent; they count as government.
    # Also left out: scenery the game only draws on the map (Giza, the Winter
    # Palace), which it names with a note that the text must never be shown.
    buildings = building_defs.filter_map do |id, d|
      next if d[:group].to_s.include?("subsistence")
      next if text(id).to_s.include?("is a dummy building")
      sector = sector_of.(d[:group]) || "government"
      next if sector == "military"
      [id, { name: text(id) || humanize(id), group: d[:group], group_name: text(d[:group]) || humanize(d[:group].to_s),
             sector: sector, icon: image(d[:icon], "buildings", 64) }]
    end.to_h
    countries.each_value { |c| c[:states].each { |st| st[:buildings].select! { |id, _| buildings.key?(id) } } }

    # Every state region, for loaded saves: they say which country owns which
    # provinces of a region, so its resources can be split exactly.
    region_info = regions.to_h do |id, r|
      [id, { name: text(id) || humanize(id.delete_prefix("STATE_")), **r.slice(:provinces, :arable_land, :arable, :capped, :discoverable) }]
    end

    { buildings: buildings, regions: region_info, countries: countries.sort.to_h }
  end

  # principle_military_industry_3 -> "Militarized Industry (level 3)"
  def principle_name(id)
    group, level = id.delete_prefix("principle_").match(/\A(\w+?)_(\d+)\z/)&.captures
    "#{text("principle_group_#{group}") || humanize(group.to_s)} (level #{level})"
  end

  # --- Laws ----------------------------------------------------------------
  # Law groups in the game's order (power structure, economy, human rights),
  # every law with what unlocks it and what it does, and each country's laws
  # at the 1836 start. Those come from its history file, in order: one of
  # the shared effect_starting_politics_* effects (common/scripted_effects/
  # 00_political_setup.txt) and its own activate_law lines -- the last law
  # set in a group wins, as in the game. The shared effects only branch on
  # two things a country's definition decides: an Islamic state religion and
  # being a decentralized nation. A group nothing sets gets the first law in
  # it the country can see (Chiefdom only shows to decentralized nations,
  # so others get Monarchy) -- except groups tied to a social hierarchy
  # (caste hegemony), which only countries with that hierarchy have.
  # A law with unlocking_laws only stays while one of those is active too
  # (Subjecthood needs Monarchy, Theocracy, Chiefdom or Colonial
  # Administration): otherwise the group falls back to its first law the
  # country can have -- e.g. Ezo, a presidential republic, gets National
  # Supremacy. (unlocking_laws within the same group don't count: they're
  # the path a reform takes.) Navy model only exists for countries with a
  # coastal province. Checked law by law, both ways, against a save made at
  # the start (1836.1.3): every law of all 443 countries matches.
  ISLAMIC = %w[sunni shiite ibadi].freeze
  # Countries the game treats as landlocked although one of their provinces
  # borders the sea on the province map -- found by that check, the game's
  # reason isn't in the files. Sakuye (Kenya) has no navy law in the save.
  LANDLOCKED = %w[SKY].freeze
  CAESAROPAPISM_SUBJECTS = %w[colony dominion chartered_company crown_land personal_union].freeze

  def extract_laws(countries)
    groups = read(@game.join("common/law_groups/00_laws.txt")).select { |_, _, b| b.is_a?(Array) }.map do |id, _, body|
      category = Vic3Script.value(body, "law_group_category")
      { id: id, name: text(id) || humanize(id.delete_prefix("lawgroup_")), category: category,
        category_name: text("law_group_category_#{category}") || humanize(category.to_s), laws: [],
        hierarchy: Vic3Script.value(body, "linked_social_hierarchy"),
        enable: Vic3Script.value(body, "enable") }
    end
    by_group = groups.to_h { |g| [g[:id], g] }
    visible_if = {}
    laws = files("laws").flat_map { |f| read(f) }.select { |_, _, b| b.is_a?(Array) }.to_h do |id, _, body|
      group = Vic3Script.value(body, "group")
      by_group[group]&.dig(:laws)&.push(id)
      visible_if[id] = Vic3Script.value(body, "is_visible")
      [id, {
        name: text(id) || humanize(id), group: group, desc: text("#{id}_desc"),
        progressiveness: Vic3Script.value(body, "progressiveness").to_i,
        techs: Vic3Script.list(Vic3Script.value(body, "unlocking_technologies")),
        # unlocking_laws: kept below once every law's group is known.
        unlocking: Vic3Script.list(Vic3Script.value(body, "unlocking_laws")),
        modifiers: modifiers(Vic3Script.value(body, "modifier")),
        icon: image(Vic3Script.value(body, "icon"), "laws", 64)
      }]
    end

    # unlocking_laws in the law's own group are a reform path (Legacy Slavery
    # is enacted from Slave Trade), not a requirement to keep it; those in
    # other groups are: the law needs one of them active (laws: [...]).
    laws.each_value { |l| l[:laws] = l.delete(:unlocking).reject { |id| laws.dig(id, :group) == l[:group] } }

    effects = read(@game.join("common/scripted_effects/00_political_setup.txt")).select { |_, _, b| b.is_a?(Array) }.to_h { |k, _, b| [k, b] }
    # Navy model's group is only enabled for countries with a coastal state:
    # one owning any province that touches the sea (see coastal_provinces).
    coastal_tags = Set.new
    read(@game.join("common/history/states/00_states.txt")).each do |_, _, top|
      next unless top.is_a?(Array)
      top.each do |_, _, body|
        next unless body.is_a?(Array)
        Vic3Script.values(body, "create_state").each do |cs|
          tag = Vic3Script.value(cs, "country") or next
          owned = Vic3Script.list(Vic3Script.value(cs, "owned_provinces")).map(&:upcase)
          coastal_tags << tag.delete_prefix("c:") if owned.any? { |prov| coastal_provinces.include?(prov) }
        end
      end
    end
    culture_religion = files("cultures").flat_map { |f| read(f) }.select { |_, _, b| b.is_a?(Array) }
      .to_h { |id, _, body| [id, Vic3Script.value(body, "religion")] }
    subjects = CoaRules.new(@game, countries.keys.to_set)
    facts = {}
    Dir[@game.join("common/history/countries/*.txt")].sort.each do |f|
      read(f).each do |_, _, top|
        next unless top.is_a?(Array)
        top.each do |scope, _, body|
          tag = scope&.delete_prefix("c:")
          next unless scope&.start_with?("c:") && body.is_a?(Array) && countries.key?(tag)
          definition = country_definitions[tag] || []
          country = {
            tag: tag,
            overlord: subjects.subject_pact(tag)&.first,
            subject_type: subjects.subject_pact(tag)&.last,
            type: Vic3Script.value(definition, "country_type"),
            religion: Vic3Script.value(definition, "religion") || culture_religion[Vic3Script.list(Vic3Script.value(definition, "cultures")).first],
            hierarchy: Vic3Script.value(definition, "social_hierarchy"),
            coastal: coastal_tags.include?(tag) && !LANDLOCKED.include?(tag)
          }
          facts[tag] = country
          active = {}
          apply_laws(body, country, effects, laws, active)
          techs = countries[tag][:techs].to_set
          applies = groups.reject { |g| (g[:hierarchy] && g[:hierarchy] != country[:hierarchy]) || !group_enabled?(g[:enable], country) }
          allowed = lambda do |law|
            (visible_if[law].nil? || law_condition?(visible_if[law], country, unknown: true)) &&
              laws[law][:techs].all? { |t| techs.include?(t) } &&
              (laws[law][:laws].empty? || laws[law][:laws].any? { |l| active.value?(l) })
          end
          # First fill every empty group, then replace laws whose required
          # laws aren't active -- in that order, since a requirement can be
          # met by another group's default (Mexico's Cultural Exclusion needs
          # a slavery law, which only the default gives it). Repeat while
          # that changes anything: a replacement can affect another group.
          5.times do
            applies.each { |g| active[g[:id]] ||= g[:laws].find(&allowed) }
            invalid = applies.select do |g|
              law = active[g[:id]]
              law && laws[law][:laws].any? && laws[law][:laws].none? { |l| active.value?(l) }
            end
            break if invalid.empty?
            invalid.each { |g| active[g[:id]] = g[:laws].find(&allowed) }
          end
          countries[tag][:laws] = applies.filter_map { |g| active[g[:id]] }
        end
      end
    end
    # Laws the game shows to named countries only (Russia's Third Section, Japan's Bakufu), with the subjects it
    # lets share them, as they stand at the start. The page leaves them out for everyone else.
    laws.each do |id, law|
      rule = (visible_if[id] || []).find { |entry| names_countries?(entry) } or next
      law[:only] = facts.select { |_, country| law_condition?([rule], country) }.keys
    end
    [groups.reject { |g| g[:laws].empty? }.map { |g| g.except(:hierarchy, :enable) }, laws]
  end

  # c:RUS ?= this, or an OR of that and subjects of the country (not of cultures or anything else).
  def names_countries?((key, _, value))
    return value == "this" if key&.start_with?("c:")

    key == "OR" && value.any? { |k, _, v| k&.start_with?("c:") && v == "this" } &&
      value.all? { |k, _, v| k == "AND" || (k&.start_with?("c:") && v == "this") }
  end

  def apply_laws(block, country, effects, laws, active)
    taken = false # whether the current if / else_if chain already ran a branch
    block.each do |k, _, v|
      case k
      when "activate_law"
        law = v.delete_prefix("law_type:")
        active[laws[law][:group]] = law if laws[law]
      when "if", "else_if"
        taken = false if k == "if"
        next if taken
        if (taken = law_condition?(Vic3Script.value(v, "limit") || [], country))
          apply_laws(v.reject { |key, _, _| key == "limit" }, country, effects, laws, active)
        end
      when "else"
        apply_laws(v, country, effects, laws, active) unless taken
        taken = true
      else
        apply_laws(effects[k], country, effects, laws, active) if effects.key?(k) && v == "yes"
      end
    end
  end

  # The Map tab's two files.
  #
  # map.png is the province map (map_data/provinces.png) at half size, with
  # each pixel's colour replaced by a number: which piece of the world it
  # belongs to, red = low byte, green = high byte (blue is always 0). A piece
  # is one owner's part of a state region, so a region split between
  # countries is several pieces; 0 is water (seas and lakes). Half size
  # (4096x1808) keeps the smallest states a few pixels wide and the file small.
  #
  # map.json says what the numbers mean: pieces[n] = [state region, owner
  # tag or nil], the states' names, and each owner's map colour from its
  # country definition.
  MAP_SCALE = 2

  def write_map(country_tags)
    map = @game.join("map_data")
    water = map.join("default.map").read.scan(/(?:sea_starts|lakes)\s*=\s*\{([^}]*)\}/m).flatten
                .flat_map { |list| list.scan(/x\h{6}/i) }.to_set { |x| x[1..].to_i(16) }

    region_of = {}
    traits_of = {}
    Dir[map.join("state_regions/*.txt")].sort.flat_map { |f| read(f) }.each do |id, _, body|
      next unless body.is_a?(Array)
      Vic3Script.list(Vic3Script.value(body, "provinces")).each { |p| region_of[p[1..].to_i(16)] = id }
      traits = Vic3Script.list(Vic3Script.value(body, "traits"))
      traits_of[id] = traits if traits.any?
    end
    owner_of = {}
    read(@game.join("common/history/states/00_states.txt")).each do |_, _, top|
      next unless top.is_a?(Array)
      top.each do |state, _, body|
        next unless state&.start_with?("s:") && body.is_a?(Array)
        Vic3Script.values(body, "create_state").each do |cs|
          tag = Vic3Script.value(cs, "country")&.delete_prefix("c:")
          next unless country_tags.include?(tag)
          Vic3Script.list(Vic3Script.value(cs, "owned_provinces")).each { |p| owner_of[p[1..].to_i(16)] = tag }
        end
      end
    end

    pieces = [nil]                 # pieces[0]: water
    index = {}                     # [region, owner] -> piece number
    number = Hash.new do |h, colour|
      h[colour] = if water.include?(colour) || !region_of[colour] then 0
                  else index[[region_of[colour], owner_of[colour]]] ||= (pieces << [region_of[colour], owner_of[colour]]).size - 1
                  end
    end

    png = map.join("provinces.png").to_s
    w, h = IO.popen(["magick", "identify", "-format", "%w %h", png], &:read).split.map(&:to_i)
    w /= MAP_SCALE; h /= MAP_SCALE
    raw = IO.popen(["magick", png, "-sample", "#{w}x#{h}!", "-depth", "8", "rgb:-"], "rb", &:read)
    out = String.new(capacity: w * h * 3, encoding: Encoding::BINARY)
    raw.unpack("C*").each_slice(3) { |r, g, b| n = number[(r << 16) | (g << 8) | b]; out << (n & 255) << (n >> 8) << 0 }
    raise "More map pieces (#{pieces.size}) than two bytes can number" if pieces.size > 65_536

    # Truecolour (colour type 2) and no colour profile: the page reads the numbers back exactly.
    IO.popen(["magick", "-size", "#{w}x#{h}", "-depth", "8", "rgb:-", "-strip", "-define", "png:color-type=2",
              @out.join("map.png").to_s], "wb") { |io| io.write(out) }

    owners = pieces.compact.filter_map(&:last).uniq
    regions = pieces.compact.map(&:first).uniq
    @out.join("map.json").write(JSON.generate(
      width: w, height: h, pieces: pieces.drop(1),
      states: regions.to_h { |id| [id, text(id) || humanize(id.delete_prefix("STATE_"))] },
      colors: owners.to_h { |tag| [tag, map_colour(Vic3Script.value(country_definitions[tag] || [], "color"), country_definitions[tag])] },
      **state_details(traits_of)
    ))
    pieces.size - 1
  end

  # What the map's state panel shows besides the owners (resources and
  # buildings come from economy.json): each state's traits, every trait's
  # name, icon and bonuses (and the techs that end a bad one, like quinine
  # for malaria), and each state's 1836 population by owner and culture,
  # biggest first: pops[state][tag] = [[culture, size], ...].
  def state_details(traits_of)
    defs = files("state_traits").flat_map { |f| read(f) }.select { |_, _, body| body.is_a?(Array) }.to_h { |id, _, body| [id, body] }
    traits = traits_of.values.flatten.uniq.sort.filter_map do |id|
      body = defs[id] or next
      [id, { name: text(id) || humanize(id.delete_prefix("state_trait_")),
             icon: image(Vic3Script.value(body, "icon"), "traits", 48),
             modifiers: modifiers(Vic3Script.value(body, "modifier")),
             ended_by: Vic3Script.list(Vic3Script.value(body, "disabling_technologies")).map { |t| text(t) || humanize(t) } }]
    end.to_h

    pops = Hash.new { |h, k| h[k] = Hash.new { |hh, kk| hh[kk] = Hash.new(0) } }
    Dir[@game.join("common/history/pops/*.txt")].sort.flat_map { |f| read(f) }.each do |_, _, top|
      next unless top.is_a?(Array)
      top.each do |state, _, owners|
        next unless state&.start_with?("s:") && owners.is_a?(Array)
        owners.each do |owner, _, body|
          next unless owner&.start_with?("region_state:") && body.is_a?(Array)
          Vic3Script.values(body, "create_pop").each do |pop|
            pops[state.delete_prefix("s:")][owner.delete_prefix("region_state:")][Vic3Script.value(pop, "culture")] += Vic3Script.value(pop, "size").to_i
          end
        end
      end
    end
    pops = pops.transform_values { |by_owner| by_owner.transform_values { |c| c.sort_by { |_, n| -n }.map(&:to_a) } }
    cultures = pops.values.flat_map(&:values).flatten(1).map(&:first).uniq.sort.to_h { |id| [id, text(id) || humanize(id)] }

    { traits_of: traits_of, traits: traits, pops: pops, cultures: cultures }
  end

  # A country definition's colour as "#rrggbb": either "{ r g b }" (0-255), or
  # "hsv{ h s v }" (0-1) / "hsv360{ h s v }" (0-360, 0-100), which the parser
  # reads as the word followed by a block with no key.
  def map_colour(value, body)
    if value.is_a?(Array)
      r, g, b = Vic3Script.list(value).map(&:to_f)
    elsif %w[hsv hsv360].include?(value)
      at = body.index { |k, _, v| k == "color" && v == value }
      h, s, v = Vic3Script.list(body[at + 1].last).map(&:to_f)
      h, s, v = h / 360, s / 100, v / 100 if value == "hsv360"
      r, g, b = hsv_to_rgb(h, s, v)
    else
      return "#888888"
    end
    format("#%02x%02x%02x", r.round.clamp(0, 255), g.round.clamp(0, 255), b.round.clamp(0, 255))
  end

  def hsv_to_rgb(h, s, v)
    i = (h * 6).floor % 6
    f = h * 6 - (h * 6).floor
    p, q, t = v * (1 - s), v * (1 - f * s), v * (1 - (1 - f) * s)
    [[v, t, p], [q, v, p], [p, v, t], [p, q, v], [t, p, v], [v, p, q]][i].map { |c| c * 255 }
  end

  # Land provinces touching a sea province on the province map
  # (map_data/provinces.png, one colour per province; the sea's colours are
  # default.map's sea_starts), as "XRRGGBB" like owned_provinces. Neither a
  # state region's naval exit nor its port province is enough: a region
  # split between countries can leave some of them a coast without the
  # port, others none. About 6 seconds for the 8192x3616 map.
  def coastal_provinces
    @coastal_provinces ||= begin
      map = @game.join("map_data")
      sea = map.join("default.map").read[/sea_starts\s*=\s*\{([^}]*)\}/m, 1].scan(/x\h{6}/i).map { |x| x[1..].to_i(16) }.to_set
      png = map.join("provinces.png").to_s
      w, h = IO.popen(["magick", "identify", "-format", "%w %h", png], &:read).split.map(&:to_i)
      raw = IO.popen(["magick", png, "-depth", "8", "rgb:-"], "rb", &:read)
      coastal = Set.new
      touch = ->(a, b) { coastal << b if a != b && sea.include?(a) && !sea.include?(b) }
      prev = nil
      h.times do |y|
        row = raw.byteslice(y * w * 3, w * 3).unpack("C*").each_slice(3).map { |r, g, b| (r << 16) | (g << 8) | b }
        row.each_cons(2) { |a, b| touch.(a, b); touch.(b, a) }
        prev&.each_with_index { |a, x| touch.(a, row[x]); touch.(row[x], a) }
        prev = row
      end
      coastal.to_set { |c| format("X%06X", c) }
    end
  end

  # A law group's enable trigger: the only one in use is navy model's
  # any_scope_state = { is_coastal = yes }; anything else is reported and
  # leaves the group enabled.
  def group_enabled?(enable, country)
    return true unless enable
    enable.all? do |k, _, v|
      if k == "any_scope_state" && Vic3Script.value(v, "is_coastal") == "yes" then country[:coastal]
      else
        (@unknown_law_conditions ||= Set.new).add?("enable:#{k}") && warn("Laws: unknown law group condition #{k}, group left enabled")
        true
      end
    end
  end

  # The conditions the starting laws use; anything else is reported and
  # treated as false, so a game patch adding one shows up here. For a law's
  # is_visible (picking a group's default) unknown conditions count as true
  # instead: most laws show to everyone.
  def law_condition?(limit, country, unknown: false)
    limit.all? do |k, _, v|
      case k
      when "country_is_islamic" then ISLAMIC.include?(country[:religion]) == (v == "yes")
      when "is_country_type" then country[:type] == v
      when "has_dlc_feature" then true
      when "OR" then v.any? { |entry| law_condition?([entry], country, unknown: unknown) }
      when "AND" then law_condition?(v, country, unknown: unknown)
      when /\Ac:(\w+)\z/ then v == "this" ? country[:tag] == $1 : unknown # c:RUS ?= this: a law for that one country
      when "exists" then true
      when "is_subject_of" then v == "c:#{country[:overlord]}"
      when "country_is_subject_type_valid_for_caesaropapism"
        country[:religion] == "orthodox" && CAESAROPAPISM_SUBJECTS.include?(country[:subject_type])
      else
        next true if unknown
        (@unknown_law_conditions ||= Set.new).add?(k) && warn("Laws: treating unknown condition #{k} as false")
        false
      end
    end
  end

  def extract_mobilization
    read(@game.join("common/mobilization_options/00_mobilization_option.txt")).filter_map do |id, _, body|
      next unless body.is_a?(Array)
      group = Vic3Script.value(body, "group")
      {
        id: id,
        name: text(id) || humanize(id.delete_prefix("mobilization_option_")),
        desc: text("#{id}_desc"),
        group: group,
        group_name: text("mobilization_option_group_#{group}") || text(group.to_s) || humanize(group.to_s),
        requires: Vic3Script.list(Vic3Script.value(body, "unlocking_technologies")),
        also_requires: technologies_in(Vic3Script.value(body, "possible")),
        principles: Vic3Script.list(Vic3Script.value(body, "unlocking_principles")).map { |id| principle_name(id) },
        market_goods: Vic3Script.value(body, "possible").to_s.scan(/"mg:(\w+)"/).flatten.uniq.map { |g| text(g) || humanize(g) },
        effects: modifiers(Vic3Script.value(body, "unit_modifier")),
        upkeep: goods(Vic3Script.value(body, "upkeep_modifier")),
        icon: image(Vic3Script.value(body, "texture"), "mobilization", 96)
      }
    end
  end
end

if $PROGRAM_NAME == __FILE__
  game_dir = ARGV[0] || ENV.fetch("VIC3_GAME_DIR",
    File.expand_path("~/Library/Application Support/Steam/steamapps/common/Victoria 3/game"))
  Vic3Extractor.new(game_dir, File.expand_path("vic3", __dir__)).call
end
