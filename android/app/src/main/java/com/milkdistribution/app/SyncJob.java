package com.milkdistribution.app;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import java.util.concurrent.TimeUnit;

/**
 * About every 5 hours, when there is internet, runs the same sync as the app in an
 * invisible WebView. Android decides the exact moment and may delay it.
 */
public class SyncJob extends JobService {
    private static final int JOB_ID = 1;
    private static final long TIMEOUT_MS = TimeUnit.MINUTES.toMillis(5);
    private static SyncJob running;

    private final Handler main = new Handler(Looper.getMainLooper());
    private WebView web;
    private JobParameters params;

    static void schedule(Context context) {
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler.getPendingJob(JOB_ID) != null) return;
        scheduler.schedule(new JobInfo.Builder(JOB_ID, new ComponentName(context, SyncJob.class))
                .setPeriodic(TimeUnit.HOURS.toMillis(5))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(true)
                .build());
    }

    /** Called when the app opens, so two copies never write to the database together. */
    static void stopRunning() {
        if (running != null) running.finish();
    }

    @Override
    public boolean onStartJob(JobParameters jobParams) {
        if (MainActivity.alive) return false; // the open app syncs by itself
        Log.i("MilkSync", "Background sync started");
        params = jobParams;
        running = this;
        web = new WebView(this);
        WebApp.configure(web);
        web.addJavascriptInterface(new Bridge(), "Android");
        web.loadUrl(WebApp.URL + "#background");
        main.postDelayed(this::finish, TIMEOUT_MS);
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters jobParams) {
        finish();
        return false; // it is periodic, so it runs again anyway
    }

    private void finish() {
        if (web == null) return;
        Log.i("MilkSync", "Background sync finished");
        main.removeCallbacksAndMessages(null);
        web.destroy();
        web = null;
        running = null;
        jobFinished(params, false);
    }

    private final class Bridge {
        @JavascriptInterface
        public void backgroundDone() {
            main.post(SyncJob.this::finish);
        }
    }
}
