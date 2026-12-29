package com.terramentor.app;

import android.webkit.ServiceWorkerClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import java.util.Map;

/** The app has no service worker: a script for one is not found, whoever asks. Everything else is left to the network. */
final class NoServiceWorker extends ServiceWorkerClient {

    @Override
    public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
        WebAddress address = WebAddress.parse(request.getUrl().toString());
        boolean script = address.web() && WebAddress.loosePath(address.path).equals("/sw.js");
        for (Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
            script |= header.getKey().equalsIgnoreCase("Service-Worker");
        }
        return script ? ShellFiles.missing() : null;
    }
}
