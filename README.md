# Email Verification Module

Node.js module for verifying email addresses using SMTP checks, with DNS MX lookup, robust error handling, and typo suggestions.

## Features

- Email syntax validation
- DNS MX record lookup
- SMTP mailbox probing (`RCPT TO`)
- Structured verification response
- "Did You Mean?" typo detection (Levenshtein distance <= 2)
- Comprehensive Jest test suite

## Project Structure

```text
.
|-- src/
|   `-- emailVerifier.js
|-- tests/
|   `-- emailVerifier.test.js
|-- package.json
`-- README.md
```

## Installation

```bash
npm install
```

## Run Tests

```bash
npm test
```

## Usage

```js
const { verifyEmail, getDidYouMean } = require("./src/emailVerifier");

async function run() {
  const result = await verifyEmail("user@example.com");
  console.log(result);

  const suggestion = getDidYouMean("user@gmial.com");
  console.log(suggestion); // user@gmail.com
}

run();
```

## `verifyEmail(email)` Output Format

```json
{
  "email": "user@example.com",
  "result": "valid",
  "resultcode": 1,
  "subresult": "mailbox_exists",
  "domain": "example.com",
  "mxRecords": ["mx1.example.com", "mx2.example.com"],
  "executiontime": 0.842,
  "error": null,
  "timestamp": "2026-02-11T10:30:00.000Z"
}
```

Possible values:

- `result`: `valid` | `invalid` | `unknown`
- `resultcode`: `1` (valid), `3` (unknown), `6` (invalid)
- `subresult` examples:
  - `mailbox_exists`
  - `mailbox_does_not_exist`
  - `greylisted`
  - `connection_error`
  - `syntax_invalid`
  - `typo_detected`

## Typo Detection

`getDidYouMean(email)` compares the email domain with common providers:

- `gmail.com`
- `yahoo.com`
- `hotmail.com`
- `outlook.com`

When edit distance is <= 2, it suggests a corrected email.

Example:

```js
const result = await verifyEmail("user@gmial.com");
// result.result === "invalid"
// result.subresult === "typo_detected"
// result.didyoumean === "user@gmail.com"
```

## Notes

- SMTP servers may throttle, greylist, or block probe attempts.
- Some servers accept all `RCPT TO` commands and verify later, which can produce `unknown` outcomes.
- For predictable unit tests, SMTP and DNS are mocked in `tests/emailVerifier.test.js`.
