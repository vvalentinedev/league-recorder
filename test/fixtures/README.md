`untrusted-*.pem` is a throwaway self-signed certificate (CN=127.0.0.1) used only by
`test/lol/client.test.ts` to prove LoLClient rejects TLS servers not signed by Riot's root CA.
It protects nothing. Do not reuse it.
