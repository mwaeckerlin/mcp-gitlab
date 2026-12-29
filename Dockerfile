FROM mwaeckerlin/nodejs-build AS build
ADD --chown=${BUILD_USER} package.json package.json
ADD --chown=${BUILD_USER} package-lock.json package-lock.json
RUN --mount=type=cache,target=/home/coder/.npm,uid=101,gid=1001 NODE_ENV=development npm install
# the production dependencies; sea/sbom.mjs keeps those the bundle holds
RUN npm sbom --sbom-format cyclonedx --omit dev --package-lock-only > /tmp/mcp-gitlab.cdx.json
ADD --chown=${BUILD_USER} . .
RUN NODE_ENV=production npm run build:ts
# the global esbuild of the image, called without npm run, because npm run puts node_modules/.bin first, where tsx brings another esbuild
RUN esbuild src/main.ts --bundle --platform=node --format=esm --outfile=dist/bundle.mjs --metafile=/tmp/bundle-meta.json \
    "--banner:js=import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
RUN node --build-sea sea/config.json
RUN sea-root /app/dist/mcp-gitlab
RUN mkdir -p /tmp/root/app/skills/mcp-gitlab /tmp/root/run/secrets /tmp/root/usr/share/sbom
RUN cp SKILL.md /tmp/root/app/skills/mcp-gitlab/SKILL.md
# the packages the executable holds (none), for Trivy and the scratch image check
RUN node sea/sbom.mjs /tmp/mcp-gitlab.cdx.json /tmp/bundle-meta.json /tmp/root/usr/share/sbom/mcp-gitlab.cdx.json

FROM mwaeckerlin/scratch AS production
ENV NODE_ENV=production
EXPOSE 4000
ENV MCP_GITLAB_HOST=0.0.0.0
ENV MCP_GITLAB_PORT=4000
WORKDIR /app
COPY --from=build /tmp/root /
USER "${RUN_USER}"
# exec form: the image has no shell; the executable asks /healthz at the address the server listens on
HEALTHCHECK --interval=5s --timeout=30s --start-period=10s --retries=60 \
  CMD ["/usr/bin/mcp-gitlab", "--health"]
ENTRYPOINT ["/usr/bin/mcp-gitlab"]

FROM production
