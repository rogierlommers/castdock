package server

import (
	"net"
	"net/netip"
	"strings"
)

// hostNotAllowedMessage is what a refused request is told. It names the
// setting because the reader is usually the person who runs the server.
const hostNotAllowedMessage = "This host name is not allowed. Add it to CASTDOCK_ALLOWED_HOSTS on the server, or use the server's IP address."

// localNameSuffixes are domains reserved for local use (RFC 6761, 6762 and
// 8375, and ICANN's .internal). The public DNS never answers for them, so a
// page on the internet cannot point one at this server.
var localNameSuffixes = []string{".localhost", ".local", ".home.arpa", ".internal"}

// hostPolicy decides which Host headers the server answers. It is the
// defence against DNS rebinding: a hostile page whose name is re-pointed at
// this server is same-origin to the browser, and the Host header is the only
// thing that still names the attacker.
type hostPolicy struct {
	enabled bool
	allowed map[string]struct{}
}

func newHostPolicy(enabled bool, allowed []string) hostPolicy {
	policy := hostPolicy{enabled: enabled, allowed: make(map[string]struct{}, len(allowed))}
	for _, host := range allowed {
		policy.allowed[normalizeHostName(host)] = struct{}{}
	}
	return policy
}

// allows reports whether a request's Host header may be served: an IP
// address (which no DNS answer can redirect), a name only the local network
// can resolve, or a listed name. A request without a Host header is HTTP/1.0
// from a tool, never a browser, and is served.
func (p hostPolicy) allows(hostport string) bool {
	if !p.enabled || hostport == "" {
		return true
	}
	host := hostport
	if name, _, err := net.SplitHostPort(hostport); err == nil {
		host = name
	} else if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = host[1 : len(host)-1]
	}
	if _, err := netip.ParseAddr(host); err == nil {
		return true
	}
	host = normalizeHostName(host)
	if _, listed := p.allowed[host]; listed {
		return true
	}
	return localOnlyName(host)
}

func normalizeHostName(host string) string {
	return strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
}

// localOnlyName reports whether a name is a single label or sits under a
// domain reserved for local use. Anything that is not a plain host name is
// refused rather than guessed at.
func localOnlyName(host string) bool {
	if host == "" || strings.ContainsFunc(host, func(character rune) bool {
		return !(character >= 'a' && character <= 'z' || character >= '0' && character <= '9' || character == '-' || character == '_' || character == '.')
	}) {
		return false
	}
	if !strings.Contains(host, ".") {
		return true
	}
	for _, suffix := range localNameSuffixes {
		if strings.HasSuffix(host, suffix) {
			return true
		}
	}
	return false
}
