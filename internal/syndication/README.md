# Syndication

Own external feed retrieval, RSS parsing, normalization, and refresh scheduling here. Treat remote URLs and feed contents as untrusted input.

Episode chapters are also resolved here: `feedChapters` extracts inline Podlove chapters and the Podcasting 2.0 chapters URL while mapping a feed, `Fetcher.FetchChapters` retrieves JSON chapter documents or reads the ID3v2 tag at the start of an MP3 enclosure (`id3.go`), and `ChapterService` runs lookups as background work with retry backoff. `testdata/atp721-id3.bin` is a real-world ID3v2.3 chapter tag without audio.
