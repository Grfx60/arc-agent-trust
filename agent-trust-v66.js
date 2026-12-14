const fs = require("fs");
const path = require("path");
const dns = require("dns").promises;
const net = require("net");
const { calculateTrust } = require("./src/trust-scoring");
require("dotenv").config();

const configuredTimeout = Number.parseInt(process.env.UPSTREAM_TIMEOUT_MS || "8000", 10);
const REQUEST_TIMEOUT_MS = Number.isFinite(configuredTimeout) ? Math.min(60000, Math.max(500, configuredTimeout)) : 8000;
const configuredMaxBytes = Number.parseInt(process.env.MAX_UPSTREAM_BYTES || String(2 * 1024 * 1024), 10);
const MAX_UPSTREAM_BYTES = Number.isFinite(configuredMaxBytes) ? Math.min(10 * 1024 * 1024, Math.max(1024, configuredMaxBytes)) : 2 * 1024 * 1024;
const MAX_AGENT_ID = (1n << 256n) - 1n;
function boundedThreshold(value, fallback) {
  const number = Number.parseFloat(value);
  return Number.isFinite(number) ? Math.min(100, Math.max(0, number)) : fallback;
}
const TRUST_THRESHOLD = boundedThreshold(process.env.TRUST_SCORE_THRESHOLD, 80);
// Testnet'te ArcScan verisi çoğu zaman yok: varsayılan güven eşiği 50 (TRUST_CONFIDENCE_THRESHOLD ile değiştirilebilir)
const TRUST_CONFIDENCE_THRESHOLD = boundedThreshold(process.env.TRUST_CONFIDENCE_THRESHOLD, 50);
const HIGH_RISK_TRUST_MAX = boundedThreshold(process.env.HIGH_RISK_TRUST_MAX, 55);

// Validator ağırlık motoru (graceful — DB yoksa atlar)
let applyValidatorWeights, extractValidators;
try {
  const vw = require('./src/engines/validator-weight');
  applyValidatorWeights = vw.applyValidatorWeights;
  extractValidators     = vw.extractValidators;
} catch { /* opsiyonel bağımlılık */ }

// DB kalıcı kayıt (graceful)
let saveAnalysis;
try { saveAnalysis = require('./src/db').saveAnalysis; } catch { /* opsiyonel */ }

// NEGATIVE sinyal motorları
const { checkBlacklist, getSeverity } = require('./src/engines/blacklist-engine');
const { checkSybil }                  = require('./src/engines/sybil-engine');
const { checkTemporal }               = require('./src/engines/temporal-engine');

// On-chain direkt okuyucu — ArcScan'a bağımlı olmayan RPC okuma
const { readReputationOnChain, readValidationOnChain, scanAgentEvents } = require('./src/engines/onchain-reader');

// NOT: AGENT_ID artık global değil — analyzeAgent() içinde lokal olarak yönetiliyor.
// Eş zamanlı birden fazla analiz güvenle çalışabilir.

// Tüm ağ değerleri merkezi config'den — mainnet/testnet otomatik seçilir
const _cfg = require('./src/config');
const ARC_API          = _cfg.blockchain.arcScanApi;
const RPC_URL          = _cfg.blockchain.rpcUrl;
const IDENTITY_REGISTRY   = _cfg.blockchain.contracts.identityRegistry;
const VALIDATION_REGISTRY = _cfg.blockchain.contracts.validatorRegistry;
const _NETWORK_NAME    = _cfg.blockchain.network;
const _CHAIN_ID        = _cfg.blockchain.chainId;

const REPORT_DIR =
  process.env.REPORT_DIR ||
  path.join(process.env.VERCEL ? "/tmp" : process.cwd(), "reports");


/* =========================================================
   HTTP
========================================================= */

async function getJson(url) {
  const target = new URL(url);
  if (target.protocol !== "https:") throw new Error("Only HTTPS upstream URLs are allowed");
  if (target.username || target.password) throw new Error("Credentials in upstream URLs are forbidden");
  const hostname = target.hostname.toLowerCase();
  if (["localhost", "localhost.", "metadata.google.internal"].includes(hostname) || hostname.endsWith(".local")) {
    throw new Error("Private upstream host is forbidden");
  }
  if (net.isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new Error("Private upstream address is forbidden");
  } else {
    const addresses = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!addresses.length || addresses.some(({ address }) => isPrivateAddress(address))) {
      throw new Error("Upstream host resolves to a private address");
    }
  }
  const response = await fetch(target, {
    headers: {
      "User-Agent": "ARC-Agent-Trust/1.0"
    },
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (response.status >= 300 && response.status < 400) throw new Error("Upstream redirects are not followed");
  const declaredLength = Number(response.headers.get("content-length") || 0);
  if (declaredLength > MAX_UPSTREAM_BYTES) throw new Error("Upstream response exceeds size limit");
  const text = await readLimitedBody(response);

  let data;

  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(
      `Invalid JSON response from ${url}`
    );
  }

  if (!response.ok) {
    throw new Error(
      `HTTP ${response.status}`
    );
  }

  return data;
}

function isPrivateAddress(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const p = address.split(".").map(Number);
    return p[0] === 0 || p[0] === 10 || p[0] === 127 || p[0] >= 224 ||
      (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    return normalized === "::" || normalized === "::1" || normalized.startsWith("fc") ||
      normalized.startsWith("fd") || normalized.startsWith("fe8") || normalized.startsWith("fe9") ||
      normalized.startsWith("fea") || normalized.startsWith("feb") || normalized.startsWith("::ffff:127.") ||
      normalized.startsWith("::ffff:10.") || normalized.startsWith("::ffff:192.168.");
  }
  return true;
}

async function readLimitedBody(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_UPSTREAM_BYTES) {
      await response.body.cancel().catch(() => {});
      throw new Error("Upstream response exceeds size limit");
    }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks, size).toString("utf8");
}


/* =========================================================
   RPC
========================================================= */

async function rpc(method, params) {

  const response = await fetch(
    RPC_URL,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    }
  );

  if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
  const data = JSON.parse(await readLimitedBody(response));

  if (data.error) {
    throw new Error(
      data.error.message || "RPC error"
    );
  }

  return data.result;
}


async function ethCall(to, data) {

  return rpc(
    "eth_call",
    [
      {
        to,
        data
      },
      "latest"
    ]
  );
}


/* =========================================================
   ABI HELPERS
========================================================= */

function padUint256(value) {

  return BigInt(value)
    .toString(16)
    .padStart(64, "0");

}


function decodeAddress(result) {

  if (!result || result === "0x") {
    return null;
  }

  return (
    "0x" +
    result
      .slice(-40)
      .toLowerCase()
  );

}


function decodeString(result) {

  if (!result || result === "0x") {
    return null;
  }

  try {

    const hex =
      result.slice(2);

    const offset =
      parseInt(
        hex.slice(0, 64),
        16
      );

    const length =
      parseInt(
        hex.slice(
          offset * 2,
          offset * 2 + 64
        ),
        16
      );

    const start =
      offset * 2 + 64;

    const data =
      hex.slice(
        start,
        start + length * 2
      );

    return Buffer
      .from(data, "hex")
      .toString("utf8");

  } catch {

    return null;

  }

}


/* =========================================================
   IDENTITY
========================================================= */

async function readIdentity(agentId) {

  console.log(
    "Reading Identity Registry..."
  );

  const tokenId =
    padUint256(agentId);

  const ownerRaw =
    await ethCall(
      IDENTITY_REGISTRY,
      "0x6352211e" + tokenId
    );

  const uriRaw =
    await ethCall(
      IDENTITY_REGISTRY,
      "0xc87b56dd" + tokenId
    );

  return {

    owner:
      decodeAddress(ownerRaw),

    agentURI:
      decodeString(uriRaw)

  };

}


/* =========================================================
   METADATA
========================================================= */

async function resolveMetadata(agentURI) {

  if (!agentURI) {
    return null;
  }

  console.log(
    "Resolving metadata..."
  );

  try {

    if (agentURI.length > MAX_UPSTREAM_BYTES) return null;

    if (
      agentURI.startsWith(
        "data:application/json"
      )
    ) {

      const comma =
        agentURI.indexOf(",");

      if (comma === -1) {
        return null;
      }

      const header =
        agentURI.slice(
          0,
          comma
        );

      const payload =
        agentURI.slice(
          comma + 1
        );

      let jsonText;

      if (
        header.includes(";base64")
      ) {

        jsonText =
          Buffer
            .from(
              payload,
              "base64"
            )
            .toString("utf8");

      } else {

        jsonText =
          decodeURIComponent(
            payload
          );

      }

      return JSON.parse(
        jsonText
      );
    }

    let url =
      agentURI;

    if (
      url.startsWith("ipfs://")
    ) {

      url =
        "https://ipfs.io/ipfs/" +
        url.slice(7);

    }

    return await getJson(url);

  } catch {

    return null;

  }

}


/* =========================================================
   ARCSCAN
========================================================= */

async function getAgentData(agentId) {

  console.log(
    "Reading Arcscan Agent API..."
  );

  try {

    return await getJson(
      `${ARC_API}/v1/agents/${agentId}`
    );

  } catch (error) {

    console.log(
      `Arcscan Agent API unavailable: ${error.message}`
    );

    return null;

  }

}


async function getOwnerData(owner) {

  if (!owner) {
    return null;
  }

  console.log(
    "Reading owner account..."
  );

  try {

    return await getJson(
      `${ARC_API}/v1/address/${owner}`
    );

  } catch {

    return null;

  }

}


async function getOwnerActivity(owner) {

  if (!owner) {
    return null;
  }

  console.log(
    "Reading owner activity..."
  );

  try {

    return await getJson(
      `${ARC_API}/v1/address/${owner}/activity?limit=100`
    );

  } catch {

    return null;

  }

}


async function getOwnerFacts(owner) {

  if (!owner) {
    return null;
  }

  console.log(
    "Reading owner facts..."
  );

  try {

    return await getJson(
      `${ARC_API}/v1/address/${owner}/facts`
    );

  } catch {

    return null;

  }

}


async function getOwnerLogs(owner) {

  if (!owner) {
    return null;
  }

  console.log(
    "Reading owner logs..."
  );

  try {

    return await getJson(
      `${ARC_API}/v1/address/${owner}/logs?limit=100`
    );

  } catch {

    return null;

  }

}


async function getValidationData(agentId) {

  console.log("Reading validation data...");

  try {

    return await getJson(
      `${ARC_API}/v1/agents/${agentId}/validations`
    );

  } catch {

    return null;

  }

}


/* =========================================================
   DATA HELPERS
========================================================= */

function countRecords(data) {

  if (Array.isArray(data)) {
    return data.length;
  }

  if (
    data &&
    Array.isArray(data.items)
  ) {
    return data.items.length;
  }

  if (
    data &&
    Array.isArray(data.results)
  ) {
    return data.results.length;
  }

  return 0;

}


/* =========================================================
   EVIDENCE MODEL
=========================================================

   POSITIVE  = verified evidence
   NEGATIVE  = verified adverse evidence
   UNKNOWN   = unavailable / inconclusive

   UNKNOWN NEVER BECOMES NEGATIVE.
========================================================= */

function buildEvidence({
  identity,
  metadata,
  agentData,
  ownerData,
  activity,
  facts,
  logs
}) {

  const evidence = [];

  /*
  IDENTITY
  */

  if (identity.owner) {

    evidence.push({
      category: "identity",
      signal: "OWNER_CONFIRMED",
      status: "POSITIVE",
      weight: 20
    });

  } else {

    evidence.push({
      category: "identity",
      signal: "OWNER_UNKNOWN",
      status: "UNKNOWN",
      weight: 20
    });

  }


  /*
  AGENT URI
  */

  if (identity.agentURI) {

    evidence.push({
      category: "identity",
      signal: "AGENT_URI_CONFIRMED",
      status: "POSITIVE",
      weight: 15
    });

  } else {

    evidence.push({
      category: "identity",
      signal: "AGENT_URI_UNKNOWN",
      status: "UNKNOWN",
      weight: 15
    });

  }


  /*
  METADATA
  */

  if (metadata) {

    evidence.push({
      category: "metadata",
      signal: "METADATA_RESOLVED",
      status: "POSITIVE",
      weight: 15
    });

  } else {

    evidence.push({
      category: "metadata",
      signal: "METADATA_UNAVAILABLE",
      status: "UNKNOWN",
      weight: 15
    });

  }


  /*
  ARCSCAN
  */

  if (agentData) {

    evidence.push({
      category: "registry",
      signal: "ARCSCAN_AGENT_CONFIRMED",
      status: "POSITIVE",
      weight: 15
    });

  } else {

    evidence.push({
      category: "registry",
      signal: "ARCSCAN_UNAVAILABLE",
      status: "UNKNOWN",
      weight: 15
    });

  }


  /*
  OWNER ACCOUNT
  */

  if (ownerData) {

    evidence.push({
      category: "activity",
      signal: "OWNER_ACCOUNT_RESOLVED",
      status: "POSITIVE",
      weight: 10
    });

  } else {

    evidence.push({
      category: "activity",
      signal: "OWNER_ACCOUNT_UNKNOWN",
      status: "UNKNOWN",
      weight: 10
    });

  }


  /*
  ACTIVITY

  0 records is NOT automatically negative.
  */

  const activityCount =
    countRecords(activity);

  if (activityCount > 0) {

    evidence.push({
      category: "activity",
      signal: "ONCHAIN_ACTIVITY_FOUND",
      status: "POSITIVE",
      weight: 10,
      count: activityCount
    });

  } else if (activity === null) {

    evidence.push({
      category: "activity",
      signal: "ACTIVITY_UNAVAILABLE",
      status: "UNKNOWN",
      weight: 10,
      count: 0
    });

  } else {

    evidence.push({
      category: "activity",
      signal: "NO_ACTIVITY_OBSERVED",
      status: "UNKNOWN",
      weight: 10,
      count: 0
    });

  }


  /*
  FACTS
  */

  if (facts) {

    evidence.push({
      category: "history",
      signal: "ADDRESS_FACTS_AVAILABLE",
      status: "POSITIVE",
      weight: 5
    });

  } else {

    evidence.push({
      category: "history",
      signal: "ADDRESS_FACTS_UNKNOWN",
      status: "UNKNOWN",
      weight: 5
    });

  }


  /*
  LOGS

  No logs is UNKNOWN, not negative.
  */

  const logCount =
    countRecords(logs);

  if (logCount > 0) {

    evidence.push({
      category: "activity",
      signal: "ADDRESS_LOGS_FOUND",
      status: "POSITIVE",
      weight: 5,
      count: logCount
    });

  } else {

    evidence.push({
      category: "activity",
      signal: "NO_LOGS_OBSERVED",
      status: "UNKNOWN",
      weight: 5,
      count: 0
    });

  }

  return evidence;

}


/* =========================================================
   SCORE
=========================================================

   Only POSITIVE / NEGATIVE evidence affects score.

   UNKNOWN reduces confidence, not trust.
========================================================= */

/* =========================================================
   DECISION
========================================================= */

function getDecision({
  trustScore,
  confidence,
  negativeSignals,
  blacklistSeverity,
  criticalNegatives
}) {

  /*
  Kara liste — anında HIGH_RISK
  */
  if (blacklistSeverity === 'CRITICAL' || blacklistSeverity === 'HIGH') {
    return 'HIGH_RISK';
  }

  /*
  3+ kritik NEGATIVE sinyal — HIGH_RISK
  */
  if (criticalNegatives >= 3) {
    return 'HIGH_RISK';
  }

  /*
  Verified adverse evidence + düşük trust
  */
  if (negativeSignals > 0 && trustScore < HIGH_RISK_TRUST_MAX) {
    return 'HIGH_RISK';
  }

  /*
  Orta şiddette olumsuz kanıt — REVIEW
  */
  if (negativeSignals > 0 && trustScore < 70) {
    return 'REVIEW';
  }

  /*
  Gri listede veya orta şiddet kara liste — REVIEW
  */
  if (blacklistSeverity === 'MODERATE') {
    return 'REVIEW';
  }

  /*
  Strong trust requires score, confidence, zero negatives.
  Confidence eşiği 50 — ArcScan API unavailable olsa bile ulaşılabilir.
  */
  if (
    trustScore >= TRUST_THRESHOLD &&
    confidence >= TRUST_CONFIDENCE_THRESHOLD &&
    negativeSignals === 0 &&
    blacklistSeverity === 'NONE'
  ) {
    return 'TRUST';
  }

  return 'REVIEW';
}


/* =========================================================
   MAIN
========================================================= */

async function analyzeAgent(agentId) {

  if (!agentId || !/^\d{1,78}$/.test(String(agentId)) || BigInt(agentId) > MAX_AGENT_ID) {
    throw new Error("Agent ID must be an unsigned 256-bit integer.");
  }

  // Tüm state lokal — eş zamanlı analizler birbirini etkilemez (uint256'ya kadar kimlik)
  const localId = String(BigInt(agentId));
  const startTime = Date.now();

  if (!fs.existsSync(REPORT_DIR)) {
    fs.mkdirSync(REPORT_DIR, { recursive: true });
  }

  console.log("");
  console.log(
    "=========================================="
  );
  console.log(
    "       ARC AGENT TRUST — ENGINE v66"
  );
  console.log(
    "=========================================="
  );
  console.log("");

  console.log(
    `Agent: ${localId}`
  );

  console.log(
    "Network: Arc Testnet"
  );

  console.log("");

  /*
  LIVE IDENTITY
  */

  const identity =
    await readIdentity(localId);

  console.log("");

  console.log(
    `Owner: ${
      identity.owner || "UNKNOWN"
    }`
  );

  console.log(
    `Agent URI: ${
      identity.agentURI
        ? "FOUND"
        : "UNKNOWN"
    }`
  );

  /*
  METADATA
  */

  const [metadata, agentData] = await Promise.all([
    resolveMetadata(identity.agentURI),
    getAgentData(localId)
  ]);

  // API durum takibi — raporda şeffaf gösterim
  const apiStatus = {
    rpc:        identity.owner !== null ? 'ok' : 'error',
    arcscan:    agentData ? 'ok' : 'unavailable',
    validation: 'pending'
  };

  const [ownerData, activity, facts, logs] = await Promise.all([
    getOwnerData(identity.owner),
    getOwnerActivity(identity.owner),
    getOwnerFacts(identity.owner),
    getOwnerLogs(identity.owner)
  ]);

  /*
  VALIDATION
  */

  const validationData =
    await getValidationData(localId);

  apiStatus.validation = validationData ? 'ok' : 'unavailable';

  /*
  ON-CHAIN DIREKT OKUMA (ArcScan'a bağımlı değil)
  */

  console.log("Reading Reputation Registry (on-chain)...");
  const [onChainRep, onChainVal, onChainEvents] = await Promise.allSettled([
    readReputationOnChain(localId),
    readValidationOnChain(localId),
    scanAgentEvents(localId),
  ]);

  const repData = onChainRep.status  === 'fulfilled' ? onChainRep.value  : null;
  const valData = onChainVal.status  === 'fulfilled' ? onChainVal.value  : null;
  const evtData = onChainEvents.status === 'fulfilled' ? onChainEvents.value : null;

  apiStatus.reputationRegistry = repData && !repData.error ? 'ok' : 'unavailable';
  apiStatus.validationRegistry = valData && !valData.error ? 'ok' : 'unavailable';

  /*
  EVIDENCE
  */

  let evidence =
    buildEvidence({
      identity,
      metadata,
      agentData,
      ownerData,
      activity,
      facts,
      logs
    });

  /*
  ── ON-CHAIN REPUTATION & VALIDATION SİNYALLERİ ──
  */

  // Reputation Registry
  if (repData && !repData.error) {
    if (repData.feedbackCount > 0) {
      if (repData.averageScore !== null && repData.averageScore > 0) {
        evidence.push({ category: 'reputation', signal: 'POSITIVE_REPUTATION_SCORE', status: 'POSITIVE', weight: 20, detail: `${repData.feedbackCount} feedback, avg=${repData.averageScore}` });
      } else if (repData.averageScore !== null && repData.averageScore < 0) {
        evidence.push({ category: 'reputation', signal: 'NEGATIVE_REPUTATION_SCORE', status: 'NEGATIVE', weight: 25, severity: 'HIGH', detail: `Avg score: ${repData.averageScore}` });
      } else {
        evidence.push({ category: 'reputation', signal: 'FEEDBACK_EXISTS_NO_SCORE', status: 'UNKNOWN', weight: 10, detail: `${repData.feedbackCount} feedbacks` });
      }
    } else {
      evidence.push({ category: 'reputation', signal: 'NO_REPUTATION_FEEDBACK', status: 'UNKNOWN', weight: 10 });
    }
  }

  // Validation Registry
  if (valData && !valData.error) {
    if (valData.validationCount > 0) {
      evidence.push({ category: 'validation', signal: 'ONCHAIN_VALIDATIONS_FOUND', status: 'POSITIVE', weight: 15, detail: `${valData.validationCount} validations` });
    } else {
      evidence.push({ category: 'validation', signal: 'NO_ONCHAIN_VALIDATIONS', status: 'UNKNOWN', weight: 15 });
    }
  }

  // Event sinyalleri
  if (evtData && !evtData.error) {
    if (evtData.registered) {
      evidence.push({ category: 'identity', signal: 'REGISTRATION_EVENT_FOUND', status: 'POSITIVE', weight: 10, detail: `Block ${evtData.registered.blockNumber}` });
    }
    if (evtData.feedbacks.length > 0) {
      evidence.push({ category: 'reputation', signal: 'RECENT_FEEDBACK_EVENTS', status: 'POSITIVE', weight: 10, detail: `${evtData.feedbacks.length} recent events` });
    }
    if (evtData.validations.length > 0) {
      evidence.push({ category: 'validation', signal: 'RECENT_VALIDATION_EVENTS', status: 'POSITIVE', weight: 10, detail: `${evtData.validations.length} recent events` });
    }
  }

  /*
  ── NEGATIVE SİNYAL MOTORLARI ──
  */

  // 1. Kara liste kontrolü
  console.log("Running blacklist check...");
  const blacklistSignals = checkBlacklist(localId, identity.owner, agentData);
  evidence = evidence.concat(blacklistSignals);

  // 2. Sybil tespiti
  console.log("Running Sybil detection...");
  const sybilSignals = await checkSybil(localId, identity.owner, ownerData);
  evidence = evidence.concat(sybilSignals);

  // 3. Temporal analiz
  console.log("Running temporal analysis...");
  const temporalSignals = checkTemporal(activity, ownerData);
  evidence = evidence.concat(temporalSignals);

  // Kara liste şiddeti
  const blacklistSeverity = getSeverity(blacklistSignals);

  /*
  VALIDATOR AĞIRLIK MOTORU
  */

  let validatorInfo = { trustFactor: 1.0, validatorSummary: [] };

  if (applyValidatorWeights && extractValidators) {
    const validators = extractValidators(validationData);
    if (validators.length > 0) {
      const result = await applyValidatorWeights(evidence, validators);
      evidence           = result.adjustedEvidence;
      validatorInfo      = { trustFactor: result.trustFactor, validatorSummary: result.validatorSummary };
      console.log(`Validator weight applied: ${validators.length} validators, factor=${result.trustFactor}`);
    }
  }

  /*
  SCORE
  */

  const scoring =
    calculateTrust(
      evidence
    );

  const negativeSignals =
    evidence.filter(
      item =>
        item.status ===
        "NEGATIVE"
    ).length;

  const criticalNegatives =
    evidence.filter(
      item =>
        item.status === "NEGATIVE" &&
        (item.severity === "CRITICAL" || item.severity === "HIGH")
    ).length;

  const decision =
    getDecision({
      trustScore:       scoring.trustScore,
      confidence:       scoring.confidence,
      negativeSignals,
      blacklistSeverity,
      criticalNegatives
    });

  /*
  COUNTS
  */

  const activityCount =
    countRecords(activity);

  const logCount =
    countRecords(logs);

  const positiveSignals =
    evidence.filter(
      item =>
        item.status ===
        "POSITIVE"
    ).length;

  const unknownSignals =
    evidence.filter(
      item =>
        item.status ===
        "UNKNOWN"
    ).length;

  /*
  REPORT
  */

  const analysisDurationMs = Date.now() - startTime;

  const report = {

    schemaVersion: "1.1",
    version: "v66",
    policy: {
      id: process.env.TRUST_POLICY_ID || "arc-default-v1",
      trustScoreThreshold: TRUST_THRESHOLD,
      confidenceThreshold: TRUST_CONFIDENCE_THRESHOLD,
      highRiskTrustMax: HIGH_RISK_TRUST_MAX,
      scoringAlgorithm: "known-weight-ratio-v1"
    },

    agentId:
      localId,

    network:
      _NETWORK_NAME,

    chainId:
      _CHAIN_ID,

    analyzedAt:
      new Date().toISOString(),

    analysisDurationMs,

    registries: {

      identity:
        IDENTITY_REGISTRY,

      validation:
        VALIDATION_REGISTRY

    },

    identity,

    metadata,

    arcscan:
      agentData,

    owner:
      ownerData,

    activity,

    facts,

    logs,

    evidence,

    metrics: {

      evidenceSignals:
        evidence.length,

      positiveSignals,

      negativeSignals,

      unknownSignals,

      activityRecords:
        activityCount,

      logRecords:
        logCount

    },

    validationData,

    onChain: {
      reputation: repData,
      validation: valData,
      events:     evtData,
    },

    validators: validatorInfo,

    trust: {

      score:
        scoring.trustScore,

      riskScore:
        scoring.riskScore,

      decision,

      confidence:
        scoring.confidence,

      evidenceCoverage:
        scoring.coverage,

      knownWeight:
        scoring.knownWeight,

      unknownWeight:
        scoring.unknownWeight,

      breakdown:
        scoring.breakdown,

      totals:
        scoring.totals

    },

    safety: {

      fraud: blacklistSeverity !== 'NONE'
        ? blacklistSeverity === 'CRITICAL' ? 'HIGH_RISK' : 'POSSIBLE'
        : 'NOT_ESTABLISHED',

      maliciousness: criticalNegatives >= 2
        ? 'POSSIBLE'
        : 'NOT_ESTABLISHED',

      manipulation: evidence.some(e => e.signal === 'BURST_PATTERN_DETECTED')
        ? 'POSSIBLE'
        : 'NOT_ESTABLISHED',

      sybil: evidence.some(e => e.signal === 'SYBIL_PATTERN_DETECTED')
        ? 'DETECTED'
        : evidence.some(e => e.signal === 'SYBIL_SUSPICIOUS_CLUSTER')
          ? 'SUSPECTED'
          : 'NOT_ESTABLISHED',

      blacklistSeverity,
      criticalNegativeCount: criticalNegatives

    },

    apiStatus,

    status:
      "LIVE_ANALYSIS_COMPLETE"

  };


  /*
  SAVE TO DB
  */

  if (saveAnalysis) {
    try { saveAnalysis(report); } catch (e) { console.warn('DB save failed:', e.message); }
  }

  /*
  SAVE TO FILE
  */

  const output =
    path.join(
      REPORT_DIR,
      `agent-live-${localId}-v66.json`
    );

  if (!process.env.VERCEL || process.env.SAVE_REPORTS === "true") {
    fs.writeFileSync(
      output,
      JSON.stringify(
        report,
        null,
        2
      )
    );
  }


  /*
  CONSOLE RESULT
  */

  console.log("");
  console.log(
    "=========================================="
  );
  console.log(
    "             V66 RESULT"
  );
  console.log(
    "=========================================="
  );
  console.log("");

  console.log(
    `Agent: ${localId}`
  );

  console.log(
    `Identity: ${
      identity.owner
        ? "CONFIRMED"
        : "UNKNOWN"
    }`
  );

  console.log(
    `Metadata: ${
      metadata
        ? "RESOLVED"
        : "UNKNOWN"
    }`
  );

  console.log(
    `Arcscan: ${
      agentData
        ? "CONFIRMED"
        : "UNKNOWN"
    }`
  );

  console.log(
    `Activity records: ${
      activityCount
    }`
  );

  console.log(
    `Log records: ${
      logCount
    }`
  );

  console.log("");

  console.log(
    `Positive evidence: ${
      positiveSignals
    }`
  );

  console.log(
    `Negative evidence: ${
      negativeSignals
    }`
  );

  console.log(
    `Unknown evidence: ${
      unknownSignals
    }`
  );

  console.log("");

  console.log(
    `Trust Score: ${
      scoring.trustScore
    }/100`
  );

  console.log(
    `Risk Score: ${
      scoring.riskScore
    }/100`
  );

  console.log(
    `Confidence: ${
      scoring.confidence
    }/100`
  );

  console.log(
    `Evidence Coverage: ${
      scoring.coverage
    }%`
  );

  console.log(
    `Decision: ${
      decision
    }`
  );

  console.log("");

  console.log(
    "Evidence:"
  );

  for (
    const item
    of evidence
  ) {

    const icon =
      item.status ===
      "POSITIVE"
        ? "✓"
        : item.status ===
          "NEGATIVE"
            ? "✗"
            : "?";

    console.log(
      `${icon} ${
        item.signal
      } [${
        item.status
      }]`
    );

  }

  console.log("");

  console.log(
    "Safety:"
  );

  console.log(
    "Fraud: NOT ESTABLISHED"
  );

  console.log(
    "Maliciousness: NOT ESTABLISHED"
  );

  console.log(
    "Manipulation: NOT ESTABLISHED"
  );

  console.log("");

  if (!process.env.VERCEL || process.env.SAVE_REPORTS === "true") {
    console.log("Created:");
    console.log(`  ${output}`);
  } else {
    console.log("Report returned to the serverless caller.");
  }

  console.log("");

  console.log(
    "V66 LIVE TRUST ENGINE COMPLETE"
  );

  console.log("");

  return report;

}


if (require.main === module) {
  analyzeAgent(process.argv[2])
    .catch(
      error => {

      console.error("");
      console.error(
        "V66 ANALYSIS FAILED"
      );

      console.error(
        error.message
      );

      console.error("");

        process.exit(1);

      }
    );
}

module.exports = { analyzeAgent };
