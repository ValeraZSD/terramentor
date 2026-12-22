package com.terramentor.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Bitmap;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;
import java.util.Locale;

/** Answers the web view by {@link RequestRule}. Capacitor's own file server never sees a request. */
final class ShellWebViewClient extends BridgeWebViewClient {

    private final MainActivity activity;
    private final Builds builds;
    private final SharedFiles shared;

    ShellWebViewClient(Bridge bridge, MainActivity activity, Builds builds) {
        super(bridge);
        this.activity = activity;
        this.builds = builds;
        this.shared = SharedFiles.of(activity);
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        String url = request.getUrl().toString();
        String method = request.getMethod();
        ShellFiles files = builds.open();
        return switch (files.list.rule.answer(method, url, request.isForMainFrame())) {
            case NETWORK -> null;
            case FILE -> files.file(WebAddress.parse(url).path, method);
            // A new page, also when the open one loads itself again: here a newer build takes over.
            case SCREEN -> builds.forPage().page(method);
            case NATIVE -> shared.answer(request);
            case MISSING -> ShellFiles.missing();
        };
    }

    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
        String url = request.getUrl().toString();
        RequestRule rule = builds.open().list.rule;
        RequestRule.Way way = request.isForMainFrame() ? rule.mainFrameWay(url) : rule.subFrameWay(url);
        switch (way) {
            case STAY -> {
                return false;
            }
            case BROWSER -> open(new Intent(Intent.ACTION_VIEW, request.getUrl()).addCategory(Intent.CATEGORY_BROWSABLE));
            case APP -> open(new Intent(url.toLowerCase(Locale.ROOT).startsWith("tel:") ? Intent.ACTION_DIAL : Intent.ACTION_SENDTO, request.getUrl()));
            case REFUSE -> {}
        }
        return true;
    }

    private void open(Intent intent) {
        try {
            activity.startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException e) {
            // No app for it: the page stays as it is.
        }
    }

    @Override
    public void doUpdateVisitedHistory(WebView view, String url, boolean isReload) {
        super.doUpdateVisitedHistory(view, url, isReload);
        activity.historyChanged(url);
    }

    /** For each new document of the main frame, also one the page loads by itself; not for a change of its address. */
    @Override
    public void onPageStarted(WebView view, String url, Bitmap icon) {
        super.onPageStarted(view, url, icon);
        activity.pageStarted();
    }

    /** Its first part is there now, and drawn when the callback comes. */
    @Override
    public void onPageCommitVisible(WebView view, String url) {
        super.onPageCommitVisible(view, url);
        view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
            @Override
            public void onComplete(long request) {
                activity.pageDrawn();
            }
        });
    }

    @Override
    public void onPageFinished(WebView view, String url) {
        super.onPageFinished(view, url);
        activity.pageFinished(url);
    }

    @Override
    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        super.onRenderProcessGone(view, detail);
        activity.pageDied();
        return true;
    }
}
