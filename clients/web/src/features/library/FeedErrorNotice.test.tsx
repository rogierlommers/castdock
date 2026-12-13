import { describe, expect, it } from "vitest";

import { feedErrorHint } from "./FeedErrorNotice";

describe("feed error hints", () => {
  it.each([
    ["parse feed: failed to detect feed type: got an HTML document, not a feed", /web page, not a podcast feed/],
    ["fetch feed: unexpected HTTP status 404", /couldn't find this feed \(HTTP 404\)/],
    ["fetch feed: unexpected HTTP status 503", /had a problem \(HTTP 503\)/],
    ["fetch feed: unexpected HTTP status 418", /unexpected response \(HTTP 418\)/],
    ["feed exceeds configured size limit: response exceeds configured limit 10 bytes; increase CASTDOCK_MAX_FEED_BYTES", /CASTDOCK_MAX_FEED_BYTES/],
    ["fetch feed: Get \"https://x\": stopped after 5 redirects", /redirected too many times/],
    ["fetch feed: dial tcp: lookup nope.invalid: no such host", /host name couldn't be found/],
    ["something new", /try again on the next scheduled refresh/],
  ])("explains %s", (error, hint) => {
    expect(feedErrorHint(error)).toMatch(hint);
  });
});
