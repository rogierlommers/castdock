package content

import (
	"strings"

	"github.com/microcosm-cc/bluemonday"
	xhtml "golang.org/x/net/html"
)

var showNotesPolicy = func() *bluemonday.Policy {
	policy := bluemonday.UGCPolicy()
	policy.RequireNoFollowOnLinks(true)
	policy.RequireNoReferrerOnLinks(true)
	policy.AddTargetBlankToFullyQualifiedLinks(true)
	return policy
}()

// SanitizeShowNotes preserves useful podcast formatting while removing active
// or unsafe publisher content. Call it during ingestion and again before HTML
// rendering so persisted content never becomes an implicit trust boundary.
func SanitizeShowNotes(value string) string {
	return strings.TrimSpace(showNotesPolicy.Sanitize(value))
}

// PlainText flattens publisher markup to whitespace-normalized text, dropping
// script and style contents.
func PlainText(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	root, err := xhtml.Parse(strings.NewReader(value))
	if err != nil {
		return value
	}
	var output strings.Builder
	var walk func(*xhtml.Node)
	walk = func(node *xhtml.Node) {
		if node.Type == xhtml.ElementNode && (node.Data == "script" || node.Data == "style") {
			return
		}
		if node.Type == xhtml.TextNode {
			text := strings.TrimSpace(node.Data)
			if text != "" {
				if output.Len() > 0 {
					output.WriteByte(' ')
				}
				output.WriteString(text)
			}
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			walk(child)
		}
	}
	walk(root)
	return strings.Join(strings.Fields(output.String()), " ")
}
