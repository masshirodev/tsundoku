#!/bin/sh
# The development solver's network rules (doc/EXTENSION-ENGINE.md, "The
# solver"). This runs in `solver-net`, the container that owns the network
# namespace FlareSolverr joins (`network_mode: service:solver-net` in
# ops/engine/compose.yml), so the rules bind the solver's browser without
# giving it NET_ADMIN, and without touching the host's own firewall.
#
#   solver-net hold    apply the rules, check them, then hold the namespace
#   solver-net check   exit 0 only if every rule is in place (the healthcheck)
#
# What they say: the namespace may open NEW connections to the internet and
# to its own loopback, and to nothing else. A page's scripts then can't reach
# the workstation by the bridge's gateway, its LAN or tailnet address, another
# container, or any other device on the LAN. Connections that arrive (the
# engine on the compose network, the app through the published port) are
# inbound, so their replies leave as ESTABLISHED.
#
# Only the filter table's OUTPUT chain is added to, rule by rule, and never
# flushed or given a new policy: Docker writes its embedded DNS's DNAT rules
# into this namespace's nat table (measured with Docker 29.8.0: nf_tables, so
# Alpine's default iptables, the nft one, is the matching binary), and a reset
# would take name resolution with it.
set -eu

# Every IPv4 range that is not the internet. This is src/lib/server/public-ip.ts's
# V4_NOT_GLOBAL, the list the app's own guard (net-guard.ts) refuses, range for
# range, so the solver's browser is held to what the app would ask for itself.
# The one difference is 127.0.0.0/8 on `lo`, allowed above it: the namespace's
# own loopback, where Docker's DNS (127.0.0.11) and FlareSolverr itself listen.
NOT_PUBLIC='
0.0.0.0/8
10.0.0.0/8
100.64.0.0/10
127.0.0.0/8
169.254.0.0/16
172.16.0.0/12
192.0.0.0/24
192.0.2.0/24
192.88.99.0/24
192.168.0.0/16
198.18.0.0/15
198.51.100.0/24
203.0.113.0/24
224.0.0.0/4
240.0.0.0/4
'
# Why each one matters here:
#   10/8, 172.16/12, 192.168/16  the LAN, every Docker bridge (the gateway is
#                                the host) and the compose network's engine
#   100.64/10                    the tailnet (carrier-grade NAT space)
#   127/8 off lo                 a loopback address that would leave by any
#                                interface but lo is never a real destination
#   169.254/16                   link-local, cloud metadata services included
#   0/8, 224/4, 240/4            "this network", multicast, reserved/broadcast
#   the rest                     documentation, benchmarking and protocol
#                                space: never a site, so never a page's target

# REJECT, not DROP: a page's request fails at once instead of holding the
# solver's page load open until a TCP timeout.
REJECT='-j REJECT --reject-with icmp-admin-prohibited'
REJECT6='-j REJECT --reject-with icmp6-adm-prohibited'

# One rule per line, in order, as `iptables -S OUTPUT` prints it back.
v4_rules() {
	echo '-A OUTPUT -o lo -j ACCEPT'
	echo '-A OUTPUT -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT'
	for net in $NOT_PUBLIC; do
		echo "-A OUTPUT -d $net $REJECT"
	done
}

# IPv6 is refused whole. The compose sysctl turns it off in the namespace; this
# is behind it in case that is ever not honoured.
v6_rules() {
	echo '-A OUTPUT -o lo -j ACCEPT'
	echo '-A OUTPUT -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT'
	echo "-A OUTPUT $REJECT6"
}

# Adds each rule that is not there yet (`-C` asks), so a second run in the
# same namespace adds nothing. Any failure exits non-zero, and the holder
# never reports healthy, so the solver never starts in an open namespace.
apply() {
	tool=$1
	rules=$2
	echo "$rules" | while IFS= read -r rule; do
		[ -n "$rule" ] || continue
		# shellcheck disable=SC2086 # the rule is a list of words on purpose
		check_rule=$(echo "$rule" | sed 's/^-A /-C /')
		# shellcheck disable=SC2086
		$tool -w $check_rule 2>/dev/null || $tool -w $rule
	done
}

# The rules read back from the kernel must hold every expected line, in this
# order, with nothing before them: a rule inserted above them by anyone
# would change what they mean.
check() {
	tool=$1
	rules=$2
	have=$($tool -w -S OUTPUT | grep '^-A OUTPUT') || return 1
	[ "$have" = "$(echo "$rules" | grep .)" ]
}

case "${1:-hold}" in
	check)
		check iptables "$(v4_rules)" && check ip6tables "$(v6_rules)"
		;;
	hold)
		apply iptables "$(v4_rules)"
		apply ip6tables "$(v6_rules)"
		if ! { check iptables "$(v4_rules)" && check ip6tables "$(v6_rules)"; }; then
			echo 'solver-net: the rules did not read back as written' >&2
			exit 1
		fi
		echo 'solver-net: rules in place; holding the namespace'
		# PID 1 ignores a default SIGTERM, so say what to do with it.
		trap 'exit 0' TERM INT
		while :; do
			sleep 3600 &
			wait $! || true
		done
		;;
	*)
		echo "usage: solver-net [hold|check]" >&2
		exit 2
		;;
esac
