# Security

Please report vulnerabilities privately through GitHub's **"Report a vulnerability"** button on this repository's
Security tab, not in public issues. Include steps to reproduce and the impact you expect.

Callwell handles phone numbers, call recordings and transcripts, and spends money on a Telnyx account. When
self-hosting, follow the security checklist in [`docs/HOSTING.md`](docs/HOSTING.md#8-security-checklist), and run
`npm run security:test` after changing auth, routing or API code.
