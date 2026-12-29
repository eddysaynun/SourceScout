// WebKit canonicalizes terminology codes (fra) but may keep the alternate
// bibliographic codes (fre) found in older catalogs.
// https://www.loc.gov/standards/iso639-2/php/code_list.php
const bibliographic = {
  alb: "sq",
  arm: "hy",
  baq: "eu",
  bur: "my",
  chi: "zh",
  cze: "cs",
  dut: "nl",
  fre: "fr",
  geo: "ka",
  ger: "de",
  gre: "el",
  ice: "is",
  mac: "mk",
  mao: "mi",
  may: "ms",
  per: "fa",
  rum: "ro",
  slo: "sk",
  tib: "bo",
  wel: "cy",
};

// Group explicit edition metadata by language. A translated title or the
// language of the interface says nothing about the text of a particular copy.
export function editionLanguages(value) {
  if (!value) return [];
  const languages = new Set();
  for (const field of (Array.isArray(value) ? value : [value]).slice(0, 8)) {
    if (typeof field !== "string") continue;
    for (const part of field.slice(0, 96).split(/[,;/|]/)) {
      const code = part.trim().replaceAll("_", "-");
      if (!/^[a-z]{2,3}(?:-[a-z]{4})?(?:-[a-z]{2}|-\d{3})?$/i.test(code)) continue;
      const primary = Intl.getCanonicalLocales(code)[0].split("-")[0];
      if (!/^(und|mul|mis|zxx)$/.test(primary)) languages.add(bibliographic[primary] || primary);
    }
  }
  return [...languages];
}
