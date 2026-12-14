// Imported FIRST by server/index.js, for its side effect alone. ES modules run
// in import order and server/database.js creates the library on import, so the
// umask must be set in a module imported before it.
//
// 077 makes everything this process creates (library, WAL, vault, logs, temp
// files) owner-only. privateFiles.js sets modes for the library's own files.
// Windows uses ACLs and ignores the umask.

if (process.platform !== 'win32') process.umask(0o077);
