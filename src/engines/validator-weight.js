/**
 * Arc Agent Trust — Validator Ağırlık Motoru
 *
 * Temel fikir: bir validatörün kendi güvenilirlik skoru düşükse,
 * onun verdiği onayın ağırlığı da düşer.
 *
 * Ağırlık = temel ağırlık × validatör güven faktörü (0.1 – 1.0)
 *
 * Validatör güven faktörü kaynakları (azalan öncelik):
 *   1. DB'de kayıtlı analiz geçmişi (eğer validatör de bir agent'sa)
 *   2. On-chain kayıt yaşı ve aktivite sinyali
 *   3. Varsayılan faktör: 0.7 (bilinmiyor ama tamamen sıfır da değil)
 */

const { getLatestAnalysis } = require('../db');

const DEFAULT_TRUST_FACTOR = 0.7;   // bilinmeyen validatör için
const MIN_TRUST_FACTOR     = 0.1;   // en düşük ağırlık — hiçbir zaman 0
const MAX_TRUST_FACTOR     = 1.0;

/**
 * Validatör adresini alıp trust factor döndürür.
 * @param {string} validatorAddress  — 0x... hex adres
 * @param {Object} [onchainHints]    — { registeredAt: ISOString, activityCount: number }
 */
async function getValidatorTrustFactor(validatorAddress, onchainHints = {}) {
  if (!validatorAddress) return DEFAULT_TRUST_FACTOR;

  // Validatör aynı zamanda kayıtlı bir agent'sa DB'den al
  // (Arc testnet'te validatörler de ERC-8004 token'ı olabilir)
  const stored = getLatestAnalysis(validatorAddress);
  if (stored && stored.trust?.score != null) {
    // Skoru 0–100'den 0.1–1.0 aralığına normalize et
    const factor = MIN_TRUST_FACTOR + ((stored.trust.score / 100) * (MAX_TRUST_FACTOR - MIN_TRUST_FACTOR));
    return Math.min(MAX_TRUST_FACTOR, Math.max(MIN_TRUST_FACTOR, factor));
  }

  // On-chain ipuçlarına göre temel heuristic
  if (onchainHints.registeredAt) {
    const ageDays = (Date.now() - new Date(onchainHints.registeredAt).getTime()) / 86_400_000;
    if (ageDays > 180) return 0.85;  // 6+ ay kayıtlı — biraz daha güvenilir
    if (ageDays > 30)  return 0.75;
  }

  if (onchainHints.activityCount > 100) return 0.80;
  if (onchainHints.activityCount > 10)  return 0.72;

  return DEFAULT_TRUST_FACTOR;
}

/**
 * Evidence listesini validator ağırlıklarıyla yeniden hesaplar.
 *
 * @param {Array}  evidence        — buildEvidence() çıktısı
 * @param {Array}  validators      — [{ address, onchainHints }]
 * @returns {{ adjustedEvidence, trustFactor, validatorSummary }}
 */
async function applyValidatorWeights(evidence, validators = []) {
  if (!validators.length) {
    return { adjustedEvidence: evidence, trustFactor: 1.0, validatorSummary: [] };
  }

  const validatorSummary = [];
  let totalFactor = 0;

  for (const v of validators) {
    const factor = await getValidatorTrustFactor(v.address, v.onchainHints || {});
    validatorSummary.push({ address: v.address, trustFactor: Math.round(factor * 100) / 100 });
    totalFactor += factor;
  }

  // Ortalama validatör güven faktörü
  const avgFactor = totalFactor / validators.length;

  // Evidence ağırlıklarını doğrusal olarak ölçekle
  // Sadece POSITIVE sinyalleri etkiler — UNKNOWN ve NEGATIVE değişmez
  const adjustedEvidence = evidence.map(item => {
    if (item.status !== 'POSITIVE') return item;
    return {
      ...item,
      weight:           Math.round(item.weight * avgFactor * 100) / 100,
      validatorFactor:  Math.round(avgFactor * 100) / 100,
      originalWeight:   item.weight
    };
  });

  return {
    adjustedEvidence,
    trustFactor:      Math.round(avgFactor * 100) / 100,
    validatorSummary
  };
}

/**
 * Validatör listesini basit bir validasyon kaydından çıkarır.
 * validationData — /v1/agents/:id/validations API yanıtı
 */
function extractValidators(validationData) {
  if (!validationData) return [];
  const items = Array.isArray(validationData)
    ? validationData
    : (validationData.items || validationData.results || []);

  return items.slice(0, 20).map(v => ({
    address:      v.validator || v.validatorAddress || v.address || '',
    onchainHints: {
      registeredAt:  v.registeredAt || v.created_at || null,
      activityCount: v.activityCount || v.txCount    || 0
    }
  })).filter(v => v.address);
}

module.exports = { applyValidatorWeights, getValidatorTrustFactor, extractValidators };
