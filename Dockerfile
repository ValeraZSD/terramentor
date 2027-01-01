# Terramentor — single-container image.
#
# The whole app is one Node process: Express serves the REST/SSE API and the
# built SPA from the same origin, with SQLite on a volume. There is no database
# server, no cache, no object store and no external account to create — which is
# the point, and the reason this file is short.
#
# Three dependencies are native and decide the base image: `better-sqlite3`
# (the database driver), `@napi-rs/canvas` (PDF page rendering for math
# recovery) and `sqlite-vec` (the vector extension behind semantic search).
# They ship prebuilt binaries per platform, and `npm ci` picks the one for the
# builder's base, so the builder and the runtime MUST be the same base: a binary
# picked for one libc fails at require time on another, not at build time.
#
# Each FROM names the tag AND its digest (the multi-arch index). A tag is a
# pointer anyone with push rights to it can move; the digest is the bytes, so
# a rebuild of the same commit gets the same base. The tag stays beside it for
# a reader and for Dependabot, which raises the digest weekly
# (.github/dependabot.yml, the `docker` entry) as a reviewed pull request.

# ---- deps: production node_modules ------------------------------------------
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS deps
WORKDIR /app
# .npmrc turns install scripts off: nothing compiles and no toolchain is needed. The
# packages ship binaries for amd64 and arm64, the two platforms this image is for.
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev
# The label finder's engine ships 130 MB of browser builds beside the 15 MB Node loads.
COPY tools/lib/packageStrip.mjs ./
RUN node packageStrip.mjs --engine node_modules

# ---- build: the SPA ----------------------------------------------------------
# A separate stage because `vite build` needs devDependencies that must not end
# up in the runtime image.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci
COPY . .
RUN npm run build

# ---- runtime -----------------------------------------------------------------
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3001 \
    # Bind all interfaces INSIDE the container. That is not an exposure
    # decision: the app's own default is 127.0.0.1 precisely so it is not
    # reachable from the LAN, and in a container that default would make it
    # unreachable from the host too. Compose publishes the port to 127.0.0.1
    # only, so the security posture is unchanged — the boundary just moved from
    # the process to the port mapping.
    HOST=0.0.0.0 \
    # The durable state. Almost everything — generated lessons, vectors, the
    # whole library — lives inside this one file.
    DB_PATH=/data/terramentor.db \
    # ...with ONE exception, and it has to be on the volume too: files whose
    # bytes are too big to want in SQLite (vault originals, the pictures and
    # audio from an imported Anki deck) are stored beside it, content-addressed.
    # Left at its default these landed in the container's own filesystem and
    # vanished on the next `--build`, while the database that references them
    # survived — a library still claiming to hold files it can no longer serve,
    # which is worse than losing both.
    #
    # NOTE the trailing backslash on the line above. A `#` mid-line is NOT a
    # comment in a Dockerfile — only a line that STARTS with one is — so an
    # inline comment here would swallow the continuation: the ENV would end
    # early and `VAULT_ROOT=...` below would parse as an unknown instruction.
    VAULT_ROOT=/data/vault

# The commit this image was built from. There is no `.git` in the image, so
# without this the app can only report its package version — and "1.0.0" alone
# does not distinguish a release build from someone's local build of the same
# tag plus three commits. Passed by .github/workflows/release.yml; a hand build
# that omits it degrades to no commit rather than a wrong one.
ARG GIT_SHA=""
ARG BUILD_TIME=""
# "1" in the image the release workflow publishes: an image you build yourself is
# not counted as an install (docs/SECURITY.md, "Anonymous statistics").
ARG TERRAMENTOR_RELEASE=""
# TERRAMENTOR_DOCKER: Podman and Kubernetes have no /.dockerenv to tell it by.
ENV GIT_SHA=$GIT_SHA \
    BUILD_TIME=$BUILD_TIME \
    TERRAMENTOR_DOCKER=1 \
    TERRAMENTOR_RELEASE=$TERRAMENTOR_RELEASE

COPY --chown=node:node --from=deps  /app/node_modules ./node_modules
COPY --chown=node:node --from=build /app/dist ./dist
COPY --chown=node:node server ./server
COPY --chown=node:node public ./public
COPY --chown=node:node package.json LICENSE THIRD_PARTY_NOTICES.md ./
# The MCP server an agent in another app starts (docs/MCP.md), run with
# `docker exec -i terramentor node mcp/index.js`.
COPY --chown=node:node mcp ./mcp
# What server/ imports from src/ (the card scheduler), and the translations the
# MCP views read. tools/lib/runtimeSources.mjs finds the imports, and
# tools/desktop-gates.mjs fails if a line here does not copy one of them.
COPY --chown=node:node src/utils/srs.ts src/utils/clamp.ts src/utils/cardText.ts src/utils/questionHash.ts src/utils/wordList.ts src/utils/details.ts src/utils/blockTags.ts src/utils/timeline.ts src/utils/mathText.ts src/utils/spokenWords.ts ./src/utils/
COPY --chown=node:node src/components/visuals/palette.ts src/components/visuals/registry.ts ./src/components/visuals/
COPY --chown=node:node src/i18n/key.ts ./src/i18n/
COPY --chown=node:node src/locales ./src/locales

# Run unprivileged. `node` (uid 1000) ships with the base image; /data is chowned
# so the volume is writable when Docker creates it empty on first run.
#
# Ownership is set on each COPY rather than by a `chown -R` afterwards: a
# recursive chown rewrites every file it touches into a NEW layer, which for
# node_modules meant ~185s of build time and a second full copy of the
# dependency tree in the image.
#
# 0700: the library is for the account that runs the app. Docker copies this
# mode onto a named volume it creates empty on first run; a bind-mounted folder
# keeps its own, and the server says at start-up if that one is open.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
VOLUME ["/data"]
EXPOSE 3001

# Uses the runtime's own fetch rather than curl/wget, neither of which is in the
# slim image — installing a package purely to answer "is it up" is not worth an
# extra layer.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/index.js"]
