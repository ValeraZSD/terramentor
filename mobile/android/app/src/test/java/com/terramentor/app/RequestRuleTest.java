package com.terramentor.app;

import static com.terramentor.app.RequestRule.Answer.FILE;
import static com.terramentor.app.RequestRule.Answer.MISSING;
import static com.terramentor.app.RequestRule.Answer.NATIVE;
import static com.terramentor.app.RequestRule.Answer.NETWORK;
import static com.terramentor.app.RequestRule.Answer.SCREEN;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.util.List;
import java.util.Set;
import org.junit.Test;

public class RequestRuleTest {

    private static final String SITE = "https://learn.example";
    private final RequestRule rule = new RequestRule(
        "learn.example",
        List.of("/", "/projects", "/review", "/project/:projectId", "/project/:projectId/:view/:nodeId"),
        Set.of("/index.html", "/sandbox.html", "/theme-boot.js", "/assets/index-AbC1.js")
    );

    private void main(RequestRule.Answer want, String url) {
        assertEquals("main GET " + url, want, rule.answer("GET", url, true));
    }

    private void sub(RequestRule.Answer want, String url) {
        assertEquals("sub GET " + url, want, rule.answer("GET", url, false));
    }

    @Test
    public void theAppAnswersItsFilesAndScreens() {
        sub(FILE, SITE + "/assets/index-AbC1.js");
        sub(FILE, SITE + "/theme-boot.js?v=2");
        assertEquals(FILE, rule.answer("HEAD", SITE + "/theme-boot.js", false));
        main(SCREEN, SITE);
        main(SCREEN, SITE + "/");
        main(SCREEN, SITE + "/projects");
        main(SCREEN, SITE + "/projects/");
        main(SCREEN, SITE + "/project/12?tab=/api/x#/site/y");
        main(SCREEN, SITE + "/project/12/study/34");
        main(SCREEN, SITE + ":443/review");
    }

    /** The failure this rule exists for: the client's page as a 200 for a call of the server. */
    @Test
    public void theServerKeepsEverythingElse() {
        for (String path : List.of("/api/projects", "/site/account.json", "/site/sign-in", "/site/privacy", "/connect", "/unknown", "/api")) {
            main(NETWORK, SITE + path);
            sub(NETWORK, SITE + path);
        }
        // A screen only as the main page; every call and upload goes out, also to a screen's or a file's path.
        sub(NETWORK, SITE + "/projects");
        for (String method : List.of("POST", "PUT", "DELETE", "PATCH", "OPTIONS", "get")) {
            for (String path : List.of("/api/projects", "/site/sign-out", "/projects", "/theme-boot.js")) {
                assertEquals(NETWORK, rule.answer(method, SITE + path, false));
            }
        }
        // One segment for a name, no more and no less.
        main(NETWORK, SITE + "/project");
        main(NETWORK, SITE + "/project//");
        main(NETWORK, SITE + "/project/1/2");
        main(NETWORK, SITE + "/project/1/2/3/4");
        main(NETWORK, SITE + "/PROJECTS");
    }

    /** Its answer would take the client's place on the screen, and the web view does not ask first. */
    @Test
    public void aFormIsNeverSentFromTheMainFrame() {
        for (String method : List.of("POST", "PUT", "DELETE", "get")) {
            for (String url : List.of(SITE + "/site/sign-out", SITE + "/projects", SITE + "/", SITE + "/api/projects", SITE + "/__app/shared/abc", "https://evil.example/")) {
                assertEquals(method + " " + url, MISSING, rule.answer(method, url, true));
            }
        }
        assertEquals(SCREEN, rule.answer("HEAD", SITE + "/projects", true));
    }

    @Test
    public void aFileOfAnotherBuildIsMissing() {
        sub(MISSING, SITE + "/assets/index-Old9.js");
        main(MISSING, SITE + "/assets/");
        sub(MISSING, SITE + "/assets/../assets/index-AbC1.js");
        sub(MISSING, SITE + "/ASSETS/index-AbC1.js");
        sub(MISSING, SITE + "/assets/%69ndex-AbC1.js");
    }

    @Test
    public void aServiceWorkerIsNeverFound() {
        for (String path : List.of("/sw.js", "/sw.js?x=1", "/%73w.js", "/%2573w.js", "//sw.js", "/x/../sw.js", "/x/%2e%2e/sw.js", "/SW.js", "/./sw.js")) {
            sub(MISSING, SITE + path);
        }
    }

    @Test
    public void nativePathsNeverReachTheNetwork() {
        sub(NATIVE, SITE + "/__app/shared/abc");
        assertEquals(NATIVE, rule.answer("POST", SITE + "/__app/shared/abc", false));
        for (String path : List.of("/__app", "/%5f_app/shared/abc", "//__app/shared/abc", "/__APP/shared/abc", "/api/../__app/shared/abc",
                "/api/%2e%2e/__app/x", "/__app%2fshared/abc", "/__app%5cshared", "/%252e%252e/%255f_app/x")) {
            sub(MISSING, SITE + path);
        }
        sub(MISSING, "https://user@learn.example/__app/shared/abc");
        sub(NETWORK, SITE + "/__apple");
    }

    @Test
    public void hostilePathsNeverBecomeAScreen() {
        for (String path : List.of("/project/..%2f..%2fapi", "/project/%2e%2e", "/project/..", "/project/a%2fb", "/project/a%5cb", "/project/a%252fb", "/project/a%2f..%2fb",
                "/project/a%00", "//projects", "/projects//", "/./projects", "/%70rojects")) {
            main(NETWORK, SITE + path);
        }
        main(MISSING, SITE + "/project\\api");
        main(MISSING, SITE + "/project/a b");
        main(MISSING, SITE + "\\projects");
    }

    @Test
    public void anotherHostIsNotTheSite() {
        for (String url : List.of("http://learn.example/", "https://learn.example:8443/", "https://learn.example.evil.example/", "https://evil.example/projects",
                "https://learn.example@evil.example/", "https://learn.example./", "https://evil.example/?https://learn.example/", "https://evil.example#@learn.example/",
                "data:text/html,x", "blob:https://learn.example/1")) {
            main(NETWORK, url);
            sub(NETWORK, url);
        }
        main(SCREEN, "HTTPS://LEARN.example/projects");
        main(MISSING, "https://a:b@learn.example/projects");
        main(MISSING, "https:/learn.example/projects");
        main(MISSING, "https://learn%2eexample/projects");
        RequestRule onAPort = new RequestRule("tm.example:8443", List.of("/"), Set.of());
        assertEquals(SCREEN, onAPort.answer("GET", "https://tm.example:8443/", true));
        assertEquals(NETWORK, onAPort.answer("GET", "https://tm.example/", true));
    }

    @Test
    public void aPageLeavesOnlyForTheRightPlace() {
        for (String url : List.of(SITE + "/", SITE + "/?topics", SITE + "/review", SITE + "/project/1?x=/api")) assertEquals(url, RequestRule.Way.STAY, rule.mainFrameWay(url));
        for (String url : List.of(SITE + "/site/sign-in", SITE + "/api/documents/1/original", SITE + "/sandbox.html", SITE + "/projects//", "http://learn.example/",
                "https://en.wikipedia.org/wiki/X", "https://learn.example:8443/")) {
            assertEquals(url, RequestRule.Way.BROWSER, rule.mainFrameWay(url));
        }
        for (String url : List.of("mailto:a@b.example", "tel:+311", "MAILTO:a@b.example")) assertEquals(url, RequestRule.Way.APP, rule.mainFrameWay(url));
        for (String url : List.of("intent://x#Intent;end", "file:///data/data/x", "content://x/y", "javascript:alert(1)", "data:text/html,x", "about:blank", "blob:https://learn.example/1",
                "terramentor-app://signed-in?code=x", "https://learn.example@evil.example/", "https://learn.example\\@evil.example/", SITE + "/__app/shared/x", "", "projects")) {
            assertEquals(url, RequestRule.Way.REFUSE, rule.mainFrameWay(url));
        }
    }

    @Test
    public void aFrameCannotOpenAnotherApp() {
        for (String url : List.of(SITE + "/sandbox.html", SITE + "/api/documents/1/original", "about:srcdoc", "blob:https://learn.example/1")) {
            assertEquals(url, RequestRule.Way.STAY, rule.subFrameWay(url));
        }
        for (String url : List.of("intent://x#Intent;end", "tel:+311", "mailto:a@b.example", "https://evil.example/", "http://learn.example/", "javascript:1")) {
            assertEquals(url, RequestRule.Way.REFUSE, rule.subFrameWay(url));
        }
    }

    @Test
    public void onlyTheServersPathsAreFetchedWithTheSession() {
        for (String path : List.of("/api/documents/1/original", "/site/export/download?x=%2F..", "/api/files/a%2Fb.pdf", "/site/sign-ins")) assertTrue(path, RequestRule.isServerPath(path));
        for (String path : new String[] { null, "", "/", "api/x", "//evil.example/api/x", "/api/../__app/shared/x", "/api/%2e%2e/%2e%2e/connect", "/api\\x", "/api/a b", "/api/x#y",
                "/connect", "https://evil.example/api/x", "@evil.example/api/x", "/site/sign-in", "/site/sign-in?x=1", "/site/%2573ign-in", "/api/../site/sign-in" }) {
            assertFalse(String.valueOf(path), RequestRule.isServerPath(path));
        }
    }

    @Test
    public void onlyFilesAndExportsAreSaved() {
        for (String path : List.of("/api/projects/1/export", "/site/export/download?x=1")) assertTrue(path, RequestRule.isDownloadPath(path));
        for (String path : List.of("/site/sign-out", "/site/export", "/site/export/%2e%2e/admin", "/site/exports/x", "/connect")) {
            assertFalse(path, RequestRule.isDownloadPath(path));
        }
    }

    @Test
    public void aScreenListThatWouldHideTheServerIsRefused() {
        for (String pattern : List.of("/*", "/:any", "/api/x", "/site/x", "/__app/x", "projects")) {
            assertThrows(pattern, IllegalArgumentException.class, () -> new RequestRule("learn.example", List.of(pattern), Set.of()));
        }
    }
}
