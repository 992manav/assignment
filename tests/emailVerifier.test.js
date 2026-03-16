const {
  verifyEmail,
  getDidYouMean,
  validateEmailSyntax,
  levenshtein,
  mapSmtpCodeToResult,
} = require("../src/emailVerifier");

describe("validateEmailSyntax", () => {
  test("accepts a normal valid email", () => {
    expect(validateEmailSyntax("user@example.com").valid).toBe(true);
  });

  test("accepts plus alias and subdomain", () => {
    expect(validateEmailSyntax("john.doe+tag@mail.example.co.uk").valid).toBe(
      true,
    );
  });

  test("rejects missing @", () => {
    expect(validateEmailSyntax("user.example.com").valid).toBe(false);
  });

  test("rejects multiple @ symbols", () => {
    expect(validateEmailSyntax("a@@example.com")).toEqual(
      expect.objectContaining({ valid: false, reason: "must_contain_one_at" }),
    );
  });

  test("rejects consecutive dots", () => {
    expect(validateEmailSyntax("user..name@example.com")).toEqual(
      expect.objectContaining({
        valid: false,
        reason: "contains_consecutive_dots",
      }),
    );
  });

  test("rejects empty string", () => {
    expect(validateEmailSyntax(" ")).toEqual(
      expect.objectContaining({ valid: false, reason: "email_is_empty" }),
    );
  });

  test("rejects null", () => {
    expect(validateEmailSyntax(null)).toEqual(
      expect.objectContaining({ valid: false, reason: "email_must_be_string" }),
    );
  });

  test("rejects undefined", () => {
    expect(validateEmailSyntax(undefined)).toEqual(
      expect.objectContaining({ valid: false, reason: "email_must_be_string" }),
    );
  });

  test("rejects very long email", () => {
    const local = "a".repeat(65);
    expect(validateEmailSyntax(`${local}@example.com`)).toEqual(
      expect.objectContaining({ valid: false, reason: "local_part_too_long" }),
    );
  });
});

describe("getDidYouMean and levenshtein", () => {
  test("finds gmial.com typo", () => {
    expect(getDidYouMean("user@gmial.com")).toBe("user@gmail.com");
  });

  test("returns null for correct domain", () => {
    expect(getDidYouMean("user@gmail.com")).toBeNull();
  });

  test("levenshtein distance works", () => {
    expect(levenshtein("gmial.com", "gmail.com")).toBeLessThanOrEqual(2);
  });
});

describe("mapSmtpCodeToResult", () => {
  test("maps 550 to invalid", () => {
    expect(mapSmtpCodeToResult(550)).toEqual(
      expect.objectContaining({
        result: "invalid",
        subresult: "mailbox_does_not_exist",
      }),
    );
  });

  test("maps 450 to unknown", () => {
    expect(mapSmtpCodeToResult(450)).toEqual(
      expect.objectContaining({ result: "unknown", subresult: "greylisted" }),
    );
  });
});

describe("verifyEmail integration with mocks", () => {
  test("returns valid when RCPT is 250", async () => {
    const result = await verifyEmail("user@example.com", {
      resolveMxRecords: async () => ["mx.example.com"],
      smtpProbe: async () => ({ code: 250, message: "OK" }),
    });

    expect(result).toEqual(
      expect.objectContaining({
        email: "user@example.com",
        result: "valid",
        resultcode: 1,
        subresult: "mailbox_exists",
        domain: "example.com",
        mxRecords: ["mx.example.com"],
      }),
    );
  });

  test("returns invalid for 550 RCPT", async () => {
    const result = await verifyEmail("missing@example.com", {
      resolveMxRecords: async () => ["mx.example.com"],
      smtpProbe: async () => ({ code: 550, message: "No such user" }),
    });

    expect(result.result).toBe("invalid");
    expect(result.resultcode).toBe(6);
    expect(result.subresult).toBe("mailbox_does_not_exist");
  });

  test("returns unknown for 450 RCPT", async () => {
    const result = await verifyEmail("temp@example.com", {
      resolveMxRecords: async () => ["mx.example.com"],
      smtpProbe: async () => ({ code: 450, message: "Try later" }),
    });

    expect(result.result).toBe("unknown");
    expect(result.resultcode).toBe(3);
    expect(result.subresult).toBe("greylisted");
  });

  test("returns unknown when SMTP probe times out", async () => {
    const result = await verifyEmail("user@example.com", {
      resolveMxRecords: async () => ["mx.example.com"],
      smtpProbe: async () => {
        throw new Error("smtp_connection_timeout");
      },
    });

    expect(result.result).toBe("unknown");
    expect(result.subresult).toBe("connection_error");
    expect(result.error).toMatch(/timeout/i);
  });

  test("returns unknown when MX lookup fails", async () => {
    const result = await verifyEmail("user@example.com", {
      resolveMxRecords: async () => {
        throw new Error("ENOTFOUND");
      },
      smtpProbe: async () => ({ code: 250, message: "OK" }),
    });

    expect(result.result).toBe("unknown");
    expect(result.subresult).toBe("connection_error");
  });

  test("returns invalid typo_detected for gmial.com", async () => {
    const result = await verifyEmail("user@gmial.com", {
      resolveMxRecords: async () => {
        throw new Error("should not be called for typo");
      },
      smtpProbe: async () => ({ code: 250, message: "OK" }),
    });

    expect(result.result).toBe("invalid");
    expect(result.subresult).toBe("typo_detected");
    expect(result.didyoumean).toBe("user@gmail.com");
  });

  test("handles empty string", async () => {
    const result = await verifyEmail("");
    expect(result.result).toBe("invalid");
    expect(result.subresult).toBe("syntax_invalid");
  });

  test("handles null input", async () => {
    const result = await verifyEmail(null);
    expect(result.result).toBe("invalid");
    expect(result.subresult).toBe("syntax_invalid");
  });

  test("includes timestamp and executiontime", async () => {
    const result = await verifyEmail("user@example.com", {
      resolveMxRecords: async () => ["mx.example.com"],
      smtpProbe: async () => ({ code: 250, message: "OK" }),
    });

    expect(typeof result.timestamp).toBe("string");
    expect(Number.isFinite(result.executiontime)).toBe(true);
  });
});
