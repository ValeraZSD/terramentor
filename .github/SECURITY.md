# Security

Terramentor runs on your own computer: the library is one SQLite file there, no account is
needed, and nothing tracks what you do. An installed release shares
[anonymous statistics](../docs/SECURITY.md#anonymous-statistics), such as whether it is in use and on
which system.

## Reporting a vulnerability

Report privately, not as a public issue: **valerazsd@gmail.com**. Include what you did, what
happened, and what you expected. You will get an acknowledgement within a few days.

There is no bug bounty and no formal SLA. You will get an answer on whether it is a real
problem and, if it is, a fix and a public note about it.

Please do not test against anyone else's instance.

## Supported versions

The latest release and the current `main`. Security fixes are not backported to older tags.

## How the app is protected

[docs/SECURITY.md](../docs/SECURITY.md) is the full document:

- [how the protections fit together](../docs/SECURITY.md#how-the-protections-fit-together)
- [what is protected](../docs/SECURITY.md#what-is-protected) and
  [what is not](../docs/SECURITY.md#what-is-not-protected)
- [how to check what leaves your computer](../docs/SECURITY.md#checking-what-leaves-your-computer)
- [dependency advisories](../docs/SECURITY.md#dependency-advisories)
