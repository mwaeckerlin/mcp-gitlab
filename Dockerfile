FROM mwaeckerlin/nodejs-build AS build
ADD --chown=${BUILD_USER} package.json package.json
ADD --chown=${BUILD_USER} package-lock.json package-lock.json
RUN --mount=type=cache,target=/home/coder/.npm,uid=101,gid=1001 NODE_ENV=development npm install
ADD --chown=${BUILD_USER} . .
RUN NODE_ENV=production npm run build:ts

FROM mwaeckerlin/nodejs AS production
EXPOSE 4000
ENV MCP_GITLAB_HOST=0.0.0.0
ENV MCP_GITLAB_PORT=4000
ENV NODE_OPTIONS=--use-bundled-ca
# the server has no runtime dependency: Node.js itself and the compiled sources
COPY --from=build /app/package.json /app/package.json
COPY --from=build /app/dist /app/dist
COPY --from=build /app/SKILL.md /app/skills/mcp-gitlab/SKILL.md
# exec form: the image has no shell to run the shell form; the address is the one
# the server binds (a wildcard host is asked on its loopback address, an IPv6 host in brackets)
HEALTHCHECK --interval=5s --timeout=30s --start-period=10s --retries=60 \
  CMD ["/usr/bin/node", "-e", "const e=process.env,h=(e.MCP_GITLAB_HOST||'').trim(),a=(!h||h==='0.0.0.0')?'127.0.0.1':h==='::'?'[::1]':(h.includes(':')&&!h.startsWith('['))?'['+h+']':h;fetch('http://'+a+':'+(e.MCP_GITLAB_PORT||'4000')+'/healthz').then(async (r)=>{console.log(await r.text());process.exit(r.ok?0:1)}).catch((x)=>{console.log('not answering: '+x.message);process.exit(1)})"]
CMD ["dist/server.js"]

FROM production
