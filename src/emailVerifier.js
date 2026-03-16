const dns = require("dns");
const net = require("net");

const RESULT_CODES = {
  valid: 1,
  unknown: 3,
  invalid: 6,
};

const COMMON_DOMAINS = ["gmail.com", "yahoo.com", "hotmail.com", "outlook.com"];

function toExecutionTime(startMs) {
  return Number(((Date.now() - startMs) / 1000).toFixed(3));
}

function createBaseResult(email, startMs) {
  return {
    email,
    result: "unknown",
    resultcode: RESULT_CODES.unknown,
    subresult: "not_processed",
    domain: null,
    mxRecords: [],
    executiontime: toExecutionTime(startMs),
    error: null,
    timestamp: new Date().toISOString(),
  };
}

function setResult(payload, result, subresult, error = null) {
  payload.result = result;
  payload.resultcode = RESULT_CODES[result];
  payload.subresult = subresult;
  payload.error = error;
  return payload;
}

function parseEmail(email) {
  if (typeof email !== "string") {
    return { local: "", domain: "" };
  }

  const normalized = email.trim();
  const atCount = (normalized.match(/@/g) || []).length;
  if (atCount !== 1) {
    return { local: "", domain: "" };
  }

  const [local, domain] = normalized.split("@");
  return { local, domain: domain.toLowerCase() };
}

function validateEmailSyntax(email) {
  if (typeof email !== "string") {
    return { valid: false, reason: "email_must_be_string" };
  }

  const normalized = email.trim();
  if (!normalized) {
    return { valid: false, reason: "email_is_empty" };
  }

  if (normalized.length > 254) {
    return { valid: false, reason: "email_too_long" };
  }

  const atCount = (normalized.match(/@/g) || []).length;
  if (atCount !== 1) {
    return { valid: false, reason: "must_contain_one_at" };
  }

  const [local, domain] = normalized.split("@");

  if (!local || !domain) {
    return { valid: false, reason: "missing_local_or_domain" };
  }

  if (local.length > 64) {
    return { valid: false, reason: "local_part_too_long" };
  }

  if (domain.length > 253) {
    return { valid: false, reason: "domain_part_too_long" };
  }

  if (local.startsWith(".") || local.endsWith(".")) {
    return { valid: false, reason: "local_part_dot_position_invalid" };
  }

  if (normalized.includes("..")) {
    return { valid: false, reason: "contains_consecutive_dots" };
  }

  const localRegex = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
  if (!localRegex.test(local)) {
    return { valid: false, reason: "local_part_has_invalid_chars" };
  }

  if (!domain.includes(".")) {
    return { valid: false, reason: "domain_must_contain_dot" };
  }

  const labels = domain.split(".");
  const labelRegex = /^[A-Za-z0-9-]+$/;
  for (const label of labels) {
    if (!label) {
      return { valid: false, reason: "domain_label_empty" };
    }
    if (label.startsWith("-") || label.endsWith("-")) {
      return { valid: false, reason: "domain_label_hyphen_position_invalid" };
    }
    if (!labelRegex.test(label)) {
      return { valid: false, reason: "domain_label_invalid_chars" };
    }
  }

  return { valid: true, reason: null };
}

function levenshtein(a, b) {
  const x = a.toLowerCase();
  const y = b.toLowerCase();

  const dp = Array.from({ length: x.length + 1 }, () =>
    new Array(y.length + 1).fill(0),
  );

  for (let i = 0; i <= x.length; i += 1) {
    dp[i][0] = i;
  }
  for (let j = 0; j <= y.length; j += 1) {
    dp[0][j] = j;
  }

  for (let i = 1; i <= x.length; i += 1) {
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost,
      );
    }
  }

  return dp[x.length][y.length];
}

function getDidYouMean(email) {
  const { local, domain } = parseEmail(email);
  if (!local || !domain) {
    return null;
  }

  let bestDomain = null;
  let bestDistance = Number.MAX_SAFE_INTEGER;

  for (const candidate of COMMON_DOMAINS) {
    const distance = levenshtein(domain, candidate);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestDomain = candidate;
    }
  }

  if (bestDomain && bestDistance > 0 && bestDistance <= 2) {
    return `${local}@${bestDomain}`;
  }

  return null;
}

async function resolveMxRecords(domain, dnsClient = dns.promises) {
  const records = await dnsClient.resolveMx(domain);
  const sorted = [...records].sort((a, b) => a.priority - b.priority);
  return sorted.map((entry) => entry.exchange);
}

function smtpProbe({
  email,
  mxHost,
  fromAddress = "verifier@localhost",
  timeoutMs = 8000,
  netClient = net,
}) {
  return new Promise((resolve, reject) => {
    const socket = netClient.createConnection(25, mxHost);
    socket.setEncoding("utf8");
    socket.setTimeout(timeoutMs);

    let settled = false;
    let buffer = "";
    let multiline = [];
    let state = "greeting";

    function cleanup() {
      socket.removeAllListeners();
      if (!socket.destroyed) {
        socket.destroy();
      }
    }

    function finish(value, isError = false) {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (isError) {
        reject(value);
      } else {
        resolve(value);
      }
    }

    function send(command) {
      socket.write(`${command}\r\n`);
    }

    function handleResponse(code, text) {
      if (state === "greeting") {
        if (code === 220) {
          state = "helo";
          send("HELO localhost");
          return;
        }
        finish(new Error(`unexpected_greeting_${code}: ${text}`), true);
        return;
      }

      if (state === "helo") {
        if (code >= 250 && code < 260) {
          state = "mailfrom";
          send(`MAIL FROM:<${fromAddress}>`);
          return;
        }
        finish(new Error(`helo_failed_${code}: ${text}`), true);
        return;
      }

      if (state === "mailfrom") {
        if (code >= 250 && code < 260) {
          state = "rcpt";
          send(`RCPT TO:<${email}>`);
          return;
        }
        finish(new Error(`mailfrom_failed_${code}: ${text}`), true);
        return;
      }

      if (state === "rcpt") {
        try {
          send("QUIT");
        } catch (_error) {
          // Ignore QUIT send failure and return RCPT outcome.
        }

        finish({ code, message: text });
      }
    }

    socket.on("connect", () => {
      // Waiting for SMTP greeting from server.
    });

    socket.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || "";

      for (const line of lines) {
        if (!line.trim()) {
          continue;
        }

        multiline.push(line);
        const match = line.match(/^(\d{3})([\s-])(.*)$/);
        if (!match) {
          continue;
        }

        const code = Number(match[1]);
        const continuation = match[2] === "-";
        if (continuation) {
          continue;
        }

        const text = multiline.join(" | ");
        multiline = [];
        handleResponse(code, text);
      }
    });

    socket.on("timeout", () => {
      finish(new Error("smtp_connection_timeout"), true);
    });

    socket.on("error", (error) => {
      finish(error, true);
    });

    socket.on("end", () => {
      if (!settled && state !== "rcpt") {
        finish(new Error("smtp_connection_closed_early"), true);
      }
    });
  });
}

function mapSmtpCodeToResult(code) {
  if (code === 250 || code === 251) {
    return { result: "valid", subresult: "mailbox_exists", error: null };
  }

  if (code === 550 || code === 551 || code === 553) {
    return {
      result: "invalid",
      subresult: "mailbox_does_not_exist",
      error: `smtp_rcpt_${code}`,
    };
  }

  if (code === 450 || code === 451 || code === 452) {
    return {
      result: "unknown",
      subresult: "greylisted",
      error: `smtp_temporary_failure_${code}`,
    };
  }

  return {
    result: "unknown",
    subresult: "smtp_unclassified_response",
    error: `smtp_rcpt_${code}`,
  };
}

async function verifyEmail(email, dependencies = {}) {
  const startMs = Date.now();
  const result = createBaseResult(email, startMs);

  const syntax = validateEmailSyntax(email);
  const didyoumean = getDidYouMean(email);

  if (didyoumean) {
    result.didyoumean = didyoumean;
  }

  if (!syntax.valid) {
    if (didyoumean) {
      setResult(result, "invalid", "typo_detected", "possible_domain_typo");
    } else {
      setResult(result, "invalid", "syntax_invalid", syntax.reason);
    }

    result.executiontime = toExecutionTime(startMs);
    result.timestamp = new Date().toISOString();
    return result;
  }

  const { domain } = parseEmail(email);
  result.domain = domain;

  if (didyoumean) {
    setResult(result, "invalid", "typo_detected", "possible_domain_typo");
    result.executiontime = toExecutionTime(startMs);
    result.timestamp = new Date().toISOString();
    return result;
  }

  const resolveMx = dependencies.resolveMxRecords || resolveMxRecords;
  const probe = dependencies.smtpProbe || smtpProbe;

  try {
    const mxRecords = await resolveMx(domain);
    result.mxRecords = mxRecords;

    if (!mxRecords || mxRecords.length === 0) {
      setResult(result, "invalid", "domain_has_no_mx", "mx_records_empty");
      result.executiontime = toExecutionTime(startMs);
      result.timestamp = new Date().toISOString();
      return result;
    }

    const smtpResponse = await probe({ email, mxHost: mxRecords[0] });
    const mapped = mapSmtpCodeToResult(smtpResponse.code);

    setResult(result, mapped.result, mapped.subresult, mapped.error);
  } catch (error) {
    setResult(
      result,
      "unknown",
      "connection_error",
      error.message || String(error),
    );
  }

  result.executiontime = toExecutionTime(startMs);
  result.timestamp = new Date().toISOString();
  return result;
}

module.exports = {
  verifyEmail,
  getDidYouMean,
  validateEmailSyntax,
  levenshtein,
  mapSmtpCodeToResult,
  resolveMxRecords,
  smtpProbe,
  RESULT_CODES,
};
