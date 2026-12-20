import Foundation

/// The client-side pass over publisher show notes, mirroring the web client's allow-list: only
/// formatting elements survive, with no attributes except a web link's address and a few layout
/// hints. The output is rebuilt tag by tag, so nothing the parser did not recognize is passed on.
enum ShowNotesHTML {
    private static let allowedTags: Set<String> = [
        "a", "abbr", "b", "blockquote", "br", "caption", "cite", "code", "dd", "del", "div", "dl", "dt",
        "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "ins", "kbd", "li", "mark", "ol", "p", "pre",
        "q", "s", "small", "span", "strike", "strong", "sub", "sup", "table", "tbody", "td", "tfoot",
        "th", "thead", "time", "tr", "u", "ul",
    ]
    /// Elements whose content is not text to show; everything up to their closing tag is dropped.
    private static let droppedWithContent: Set<String> = [
        "script", "style", "iframe", "object", "embed", "noscript", "template", "svg", "math",
        "head", "title", "textarea", "select", "audio", "video", "canvas", "frameset", "applet",
    ]
    private static let numericAttributes: [String: Set<String>] = [
        "ol": ["start"], "td": ["colspan", "rowspan"], "th": ["colspan", "rowspan"],
    ]

    static func sanitized(_ html: String) -> String {
        var output = ""
        var rest = Substring(html)
        while let open = rest.firstIndex(of: "<") {
            output += rest[..<open]
            rest = rest[open...]
            if rest.hasPrefix("<!--") {
                guard let end = rest.range(of: "-->") else { return output }
                rest = rest[end.upperBound...]
                continue
            }
            guard let tag = Tag(parsing: rest) else {
                // Not a tag: a stray "<" is text.
                output += "&lt;"
                rest = rest.dropFirst()
                continue
            }
            rest = rest[tag.end...]
            if droppedWithContent.contains(tag.name) {
                // Also for "<script/>": HTML does not let these elements close themselves.
                if !tag.isClosing { rest = skipping(tag.name, in: rest) }
                continue
            }
            guard allowedTags.contains(tag.name) else { continue }
            output += tag.isClosing ? "</\(tag.name)>" : "<\(tag.name)\(allowedAttributes(of: tag))>"
        }
        return output + rest
    }

    /// The text after the closing tag of `name`, or nothing when it is never closed.
    private static func skipping(_ name: String, in text: Substring) -> Substring {
        var rest = text
        while let close = rest.range(of: "</\(name)", options: .caseInsensitive) {
            rest = rest[close.upperBound...]
            // "</scripted" does not close "script".
            if let next = rest.first, next != ">", next != "/", !next.isWhitespace { continue }
            guard let end = rest.firstIndex(of: ">") else { return "" }
            return rest[rest.index(after: end)...]
        }
        return ""
    }

    private static func allowedAttributes(of tag: Tag) -> String {
        var result = ""
        for (name, value) in tag.attributes {
            if tag.name == "a", name == "href" {
                // The scheme must be written out literally: a character reference inside it
                // ("&#106;avascript:") decodes to something else than what is checked here.
                let address = value.trimmingCharacters(in: .whitespacesAndNewlines)
                guard address.range(of: #"^https?://"#, options: [.regularExpression, .caseInsensitive]) != nil else { continue }
                result += " href=\"\(escaped(address))\""
            } else if numericAttributes[tag.name]?.contains(name) == true, let number = Int(value), (0...9999).contains(number) {
                result += " \(name)=\"\(number)\""
            }
        }
        return result
    }

    private static func escaped(_ value: String) -> String {
        value.replacingOccurrences(of: "\"", with: "&quot;")
            .replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;")
    }

    private struct Tag {
        var name = ""
        var isClosing = false
        var attributes: [(String, String)] = []
        /// The first index after the tag's ">".
        var end: Substring.Index

        /// Parses the tag that `text` starts with; nil when "<" does not start a tag or it never ends.
        init?(parsing text: Substring) {
            var index = text.index(after: text.startIndex)
            end = index
            func peek() -> Character? { index < text.endIndex ? text[index] : nil }
            if peek() == "/" {
                isClosing = true
                index = text.index(after: index)
            }
            if let first = peek(), first == "!" || first == "?" {
                // A doctype or processing instruction: dropped whole, like an unknown tag.
                guard let close = text[index...].firstIndex(of: ">") else { return nil }
                name = "!"
                end = text.index(after: close)
                return
            }
            while let character = peek(), character.isASCII, character.isLetter || character.isNumber {
                name.append(contentsOf: character.lowercased())
                index = text.index(after: index)
            }
            guard !name.isEmpty, name.first?.isLetter == true else { return nil }

            while true {
                while let character = peek(), character.isWhitespace || character == "/" {
                    index = text.index(after: index)
                }
                guard let character = peek() else { return nil }
                if character == ">" {
                    end = text.index(after: index)
                    return
                }
                var attribute = ""
                while let character = peek(), !character.isWhitespace, character != "=", character != ">", character != "/" {
                    attribute.append(contentsOf: character.lowercased())
                    index = text.index(after: index)
                }
                // A character no branch consumes (a lone "=") must still move the scan forward.
                if attribute.isEmpty { index = text.index(after: index) }
                while let character = peek(), character.isWhitespace { index = text.index(after: index) }
                var value = ""
                if peek() == "=" {
                    index = text.index(after: index)
                    while let character = peek(), character.isWhitespace { index = text.index(after: index) }
                    if let quote = peek(), quote == "\"" || quote == "'" {
                        index = text.index(after: index)
                        guard let close = text[index...].firstIndex(of: quote) else { return nil }
                        value = String(text[index..<close])
                        index = text.index(after: close)
                    } else {
                        while let character = peek(), !character.isWhitespace, character != ">" {
                            value.append(character)
                            index = text.index(after: index)
                        }
                    }
                }
                if !attribute.isEmpty { attributes.append((attribute, value)) }
            }
        }
    }
}
