import {
  CanonicalAllergens,
  CITIES,
  type CanonicalAllergen,
  type CityInfo,
  type DietType,
  DomainError,
} from "@twiggy/contracts";

const ALLERGEN_ALIASES: Record<string, CanonicalAllergen> = {
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  paneer: "dairy",
  ghee: "dairy",
  butter: "dairy",
  cheese: "dairy",
  cream: "dairy",
  doodh: "dairy",
  dahi: "dairy",

  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  atta: "gluten",
  barley: "gluten",
  rye: "gluten",
  gehun: "gluten",

  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  "soy sauce": "soy",
  tofu: "soy",

  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  moongfali: "peanut",
  mungfali: "peanut",
  shengdana: "peanut",

  tree_nut: "tree_nut",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  nut: "tree_nut",
  nuts: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  badam: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  kaju: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  pista: "tree_nut",

  egg: "egg",
  eggs: "egg",
  anda: "egg",
  ande: "egg",

  shellfish: "shellfish",
  shrimp: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  crab: "shellfish",
  lobster: "shellfish",
  jhinga: "shellfish",
};

const DIET_ALIASES: Record<string, DietType> = {
  veg: "veg",
  vegetarian: "veg",
  pure_veg: "veg",
  "pure veg": "veg",
  shakahari: "veg",

  jain: "jain",
  "jain_friendly": "jain",
  "jain friendly": "jain",
  "bina pyaz lehsun": "jain",
  "no onion no garlic": "jain",

  eggetarian: "eggetarian",
  egg: "eggetarian",
  "egg-eater": "eggetarian",
  "veg+egg": "eggetarian",
  "veg_egg": "eggetarian",

  nonveg: "nonveg",
  "non-veg": "nonveg",
  "non veg": "nonveg",
  "non_veg": "nonveg",
  nonvegetarian: "nonveg",
  "non-vegetarian": "nonveg",
  all: "nonveg",
};

export function normalizeDiet(input: string): DietType {
  const key = input.trim().toLowerCase().replace(/\s+/g, " ");
  const resolved = DIET_ALIASES[key];
  if (!resolved) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Unsupported diet '${input}'. Expected one of: veg, jain, eggetarian, nonveg.`,
      400
    );
  }
  return resolved;
}

export function normalizeAllergens(input: readonly string[]): CanonicalAllergen[] {
  const out = new Set<CanonicalAllergen>();
  for (const raw of input) {
    const cleaned = raw.trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    if (!cleaned) continue;
    const direct = ALLERGEN_ALIASES[cleaned] ?? ALLERGEN_ALIASES[cleaned.replace(/\s+/g, "_")];
    if (direct) {
      out.add(direct);
      continue;
    }
    // Also check canonical set verbatim
    const asCanonical = cleaned.replace(/\s+/g, "_") as CanonicalAllergen;
    if ((CanonicalAllergens as readonly string[]).includes(asCanonical)) {
      out.add(asCanonical);
    }
  }
  return [...out];
}

export function normalizeCity(input: string): CityInfo {
  const key = input.trim().toLowerCase();
  const city = CITIES[key];
  if (!city) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `Unsupported city '${input}'. Supported cities: ${Object.values(CITIES)
        .map((c) => c.name)
        .join(", ")}.`,
      400
    );
  }
  return city;
}

export interface HinglishHints {
  dietHint?: DietType;
  allergenHints: CanonicalAllergen[];
  maxPriceInr?: number;
  spicePreference?: "mild" | "spicy";
}

export function parseHinglishHints(text: string): HinglishHints {
  const lower = text.toLowerCase();
  let dietHint: DietType | undefined;
  if (lower.includes("bina pyaz") || lower.includes("jain") || lower.includes("no onion")) {
    dietHint = "jain";
  } else if (lower.includes("shakahari") || /\bpure\s+veg\b/.test(lower)) {
    dietHint = "veg";
  }

  const allergenHints = new Set<CanonicalAllergen>();
  if (lower.includes("moongfali") || lower.includes("peanut")) allergenHints.add("peanut");
  if (lower.includes("anda") || lower.includes("egg")) {
    if (lower.includes("no egg") || lower.includes("bina ande") || lower.includes("egg allergy")) {
      allergenHints.add("egg");
    }
  }
  if (lower.includes("doodh") || lower.includes("dairy") || lower.includes("lactose")) {
    allergenHints.add("dairy");
  }

  let maxPriceInr: number | undefined;
  const priceMatch = lower.match(/(?:under|below|ke andar|max|budget|rs\.?|₹)\s*(\d{2,5})/);
  if (priceMatch?.[1]) {
    maxPriceInr = Number(priceMatch[1]);
  }

  let spicePreference: "mild" | "spicy" | undefined;
  if (lower.includes("teekha") || lower.includes("spicy") || lower.includes("mirchi")) {
    spicePreference = "spicy";
  } else if (lower.includes("kam mirch") || lower.includes("mild") || lower.includes("fika")) {
    spicePreference = "mild";
  }

  return {
    dietHint,
    allergenHints: [...allergenHints],
    maxPriceInr,
    spicePreference,
  };
}
