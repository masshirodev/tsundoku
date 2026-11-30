# The development solver's network holder (ops/engine/compose.yml,
# solver-net.sh beside this file). FlareSolverr's own image has no iptables
# and runs as uid 1000, and the container that may write rules should not be
# the one whose browser runs strangers' pages, so the rules live in this one
# and FlareSolverr joins its namespace. Compose builds it (`up -d --build`).
#
# Alpine's default iptables is the nf_tables one, which is what Docker 29
# writes its embedded DNS rules with inside a container's namespace.
FROM alpine:3.22.8
RUN apk add --no-cache iptables ip6tables
COPY --chmod=0755 solver-net.sh /usr/local/bin/solver-net
ENTRYPOINT ["/usr/local/bin/solver-net"]
CMD ["hold"]
