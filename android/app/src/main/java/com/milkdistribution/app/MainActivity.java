package com.milkdistribution.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;
import android.widget.Toast;

import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {
    private static final int PICK_FILE = 1;
    private static final int SAVE_FILE = 2;

    /** True while the app screen exists; the background sync then stays out of its way. */
    static boolean alive;

    private WebView web;
    private ValueCallback<Uri[]> pickCallback;
    private String textToSave;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        alive = true;
        SyncJob.stopRunning();
        SyncJob.schedule(this);

        web = new WebView(this);
        WebApp.configure(web);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pickCallback != null) pickCallback.onReceiveValue(null);
                pickCallback = callback;
                // Any type: many phones do not recognise .json files.
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
                if (!launch(intent, PICK_FILE)) {
                    pickCallback = null;
                    return false;
                }
                return true;
            }
        });
        setContentView(web);
        if (isPhoneDark()) web.setBackgroundColor(Color.rgb(0x16, 0x19, 0x1c)); // no white flash
        web.loadUrl(WebApp.URL);
    }

    private boolean isPhoneDark() {
        int night = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return night == Configuration.UI_MODE_NIGHT_YES;
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        // The phone may have switched between light and dark.
        web.evaluateJavascript("window.applyTheme && applyTheme()", null);
    }

    /** Back goes to the previous screen in the app, and closes it only from the first one. */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("!!(window.goBack && goBack())", handled -> {
            if (!"true".equals(handled)) finish();
        });
    }

    private boolean launch(Intent intent, int requestCode) {
        try {
            startActivityForResult(intent, requestCode);
            return true;
        } catch (ActivityNotFoundException e) {
            toast("This phone has no Files app");
            return false;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        Uri uri = resultCode == RESULT_OK && data != null ? data.getData() : null;
        if (requestCode == PICK_FILE && pickCallback != null) {
            pickCallback.onReceiveValue(uri == null ? null : new Uri[]{uri});
            pickCallback = null;
        } else if (requestCode == SAVE_FILE) {
            String text = textToSave;
            textToSave = null;
            if (uri == null) return;
            if (text == null) {
                toast("The file was not saved. Please try again.");
                return;
            }
            try (OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
                toast("File saved");
            } catch (Exception e) {
                toast("Could not save the file: " + e.getMessage());
            }
        }
    }

    private void toast(String message) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show();
    }

    @Override
    protected void onDestroy() {
        alive = false;
        web.destroy();
        super.onDestroy();
    }

    /** Called from account.js as window.Android. */
    private final class Bridge {
        @JavascriptInterface
        public boolean isSystemDark() {
            return isPhoneDark();
        }

        /** Matches the status and navigation bars to the theme chosen in the app. */
        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public void setBars(boolean dark) {
            runOnUiThread(() -> {
                int bar = dark ? Color.rgb(0x16, 0x19, 0x1c) : Color.rgb(0x19, 0x76, 0xd2);
                getWindow().setStatusBarColor(bar);
                getWindow().setNavigationBarColor(dark ? bar : Color.BLACK);
                web.setBackgroundColor(dark ? bar : Color.WHITE);
                View root = getWindow().getDecorView();
                root.setBackgroundColor(dark ? bar : Color.WHITE);
            });
        }

        @JavascriptInterface
        public void saveFile(String name, String mimeType, String text) {
            runOnUiThread(() -> {
                textToSave = text;
                launch(new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType(mimeType)
                        .putExtra(Intent.EXTRA_TITLE, name), SAVE_FILE);
            });
        }

        @JavascriptInterface
        public void shareText(String text) {
            runOnUiThread(() -> startActivity(Intent.createChooser(
                    new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), null)));
        }
    }
}
