package com.terramentor.app;

import android.content.Context;
import android.util.AttributeSet;
import android.webkit.WebViewClient;
import com.getcapacitor.CapacitorWebView;
import java.util.Map;

/**
 * The web view, closed until the app's own client is in place. Capacitor's bridge starts the page
 * from its constructor, with a client that answers every path of the site from the app; here that
 * first load and that client are ignored.
 */
public class ShellWebView extends CapacitorWebView {

    private boolean opened;
    private boolean bridgeRefused;

    public ShellWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    public void setWebViewClient(WebViewClient client) {
        if (client instanceof ShellWebViewClient) super.setWebViewClient(client);
    }

    /**
     * Capacitor falls back to this when its message listener is refused. An object added here is in
     * every frame, the sandboxed ones too, so there is none.
     */
    @Override
    public void addJavascriptInterface(Object object, String name) {
        bridgeRefused = true;
    }

    /** The page could not get a bridge that only the page itself can use. */
    boolean bridgeRefused() {
        return bridgeRefused;
    }

    void open(ShellWebViewClient client) {
        setWebViewClient(client);
        opened = true;
    }

    @Override
    public void loadUrl(String url) {
        if (opened) super.loadUrl(url);
    }

    @Override
    public void loadUrl(String url, Map<String, String> headers) {
        if (opened) super.loadUrl(url, headers);
    }
}
