/** 驗證 I18N.zh 與 I18N.en 的 key 集合完全一致且無空字串。 */
import { I18N } from "../app/static/js/ui/i18n.js";

const zhKeys = new Set(Object.keys(I18N.zh || {}));
const enKeys = new Set(Object.keys(I18N.en || {}));

const missingInEn = [...zhKeys].filter((k) => !enKeys.has(k));
const missingInZh = [...enKeys].filter((k) => !zhKeys.has(k));
const emptyInZh = [...zhKeys].filter((k) => typeof I18N.zh[k] !== "string" || I18N.zh[k].trim() === "");
const emptyInEn = [...enKeys].filter((k) => typeof I18N.en[k] !== "string" || I18N.en[k].trim() === "");

if (missingInEn.length || missingInZh.length || emptyInZh.length || emptyInEn.length) {
  if (missingInEn.length) console.error("Missing in I18N.en:", missingInEn);
  if (missingInZh.length) console.error("Missing in I18N.zh:", missingInZh);
  if (emptyInZh.length) console.error("Empty values in I18N.zh:", emptyInZh);
  if (emptyInEn.length) console.error("Empty values in I18N.en:", emptyInEn);
  process.exit(1);
}

console.log(`OK: I18N.zh and I18N.en keys match (${zhKeys.size} keys)`);
