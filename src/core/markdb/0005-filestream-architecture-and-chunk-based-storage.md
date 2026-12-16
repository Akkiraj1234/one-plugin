# new adr decisioens on filesteam

This document contains the additional decisions made during development. It also supersedes the older ADR decisions, so the outdated decisions can be removed or replaced with the updated ones documented here.

---

1. **UTF-8 Characters Across Physical File Boundaries**

    When writing multiple bytes to a continuous stream, we will not attempt to keep UTF-8 characters within a single physical file. We will maintain a continuous byte stream without introducing gaps between physical files.

    This means a multi-byte UTF-8 character can span across two physical files. For example, a 4-byte emoji may have its first 2 bytes written at the end of the first file and the remaining 2 bytes at the beginning of the second file.

    This decision supports continuous byte-stream operations while avoiding unnecessary space, data corruption, and size-related issues.

2. **UTF-8 Decryption and Decoding**

    Never decode UTF-8 bytes until the complete chunk has been read.

    We must ensure that the entire chunk is available before attempting UTF-8 decoding to avoid issues caused by incomplete multi-byte characters.
