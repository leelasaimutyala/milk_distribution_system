package com.milkdistribution.app;

import android.annotation.SuppressLint;
import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;

/** Sets up a WebView that shows the screens packaged inside the app. */
final class WebApp {
    // Reserved by Google for content inside apps; never reaches the internet.
    private static final String HOST = "appassets.androidplatform.net";
    static final String URL = "https://" + HOST + "/index.html";

    private WebApp() {}

    @SuppressLint("SetJavaScriptEnabled")
    static void configure(WebView view) {
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        view.setWebViewClient(new Client(view.getContext().getApplicationContext()));
    }

    private static final class Client extends WebViewClient {
        private final Context context;

        Client(Context context) {
            this.context = context;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (!HOST.equals(url.getHost())) return null;
            String path = url.getPath();
            try {
                return new WebResourceResponse(mimeType(path), "utf-8", context.getAssets().open("www" + path));
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not found",
                        Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
            }
        }

        /** The page has no outside links, so nothing else may open in the app. */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            return !HOST.equals(request.getUrl().getHost());
        }

        private static String mimeType(String path) {
            if (path.endsWith(".html")) return "text/html";
            if (path.endsWith(".css")) return "text/css";
            if (path.endsWith(".js")) return "text/javascript";
            return "application/octet-stream";
        }
    }
}
