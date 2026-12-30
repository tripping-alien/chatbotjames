package net.smalltalkapps.chatbotjames;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;

import com.google.android.gms.tasks.Task;
import com.google.android.play.core.review.ReviewInfo;
import com.google.android.play.core.review.ReviewManager;
import com.google.android.play.core.review.ReviewManagerFactory;

/**
 * Smart Native Google Play In-App Review & Rating Helper.
 * 1. Smart timing: Prompts gently starting on the 2nd app launch after the UI settles (2.5s delay),
 *    and retries on later launches if an earlier attempt failed or was offline.
 * 2. Non-nagging: Max 2 successful requests lifetime; minimum 7-day cooldown between them.
 *    Failed/offline requests never consume lifetime attempts.
 * 3. Manual trigger (launchDirectly): Attempts native In-App Review first; if Google Play
 *    silently suppresses the sheet (< 500ms) or errors, falls back to the Play Store listing.
 */
public class RateHelper {
    private static final String TAG = "RateHelper";
    private static final String PREF_NAME = "SmartRatePrefs";
    private static final String KEY_LAUNCH_COUNT = "app_launch_count";
    private static final String KEY_GAMES_PLAYED = "games_played_count";
    private static final String KEY_PROMPT_COUNT = "review_prompt_count";
    private static final String KEY_LAST_PROMPT_TIME = "last_prompt_timestamp";
    private static final String KEY_DONT_SHOW_AGAIN = "dont_show_again";

    private static final int TARGET_LAUNCH_FOR_PROMPT = 2;
    private static final int MAX_PROMPTS_LIFETIME = 2;
    private static final long COOLDOWN_DAYS_MS = 7L * 24L * 60L * 60L * 1000L;
    private static final long SUPPRESSED_FLOW_THRESHOLD_MS = 500L;

    private final Activity activity;
    private final SharedPreferences prefs;
    private boolean isRequestInFlight = false;

    public RateHelper(Activity activity) {
        this.activity = activity;
        this.prefs = activity != null ? activity.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE) : null;
    }

    private boolean isActivityAlive() {
        if (activity == null || activity.isFinishing()) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1) {
            return !activity.isDestroyed();
        }
        return true;
    }

    private void recordPromptShown() {
        if (prefs == null) return;
        int promptCount = prefs.getInt(KEY_PROMPT_COUNT, 0) + 1;
        SharedPreferences.Editor editor = prefs.edit()
                .putLong(KEY_LAST_PROMPT_TIME, System.currentTimeMillis())
                .putInt(KEY_PROMPT_COUNT, promptCount);
        if (promptCount >= MAX_PROMPTS_LIFETIME) {
            editor.putBoolean(KEY_DONT_SHOW_AGAIN, true);
        }
        editor.apply();
    }

    /**
     * Called in MainActivity.onCreate() / AppActivity.onCreate().
     * Tracks app launches and triggers native in-app review starting on the 2nd start.
     */
    public void notifyAppLaunch() {
        if (activity == null || prefs == null) return;

        int launches = prefs.getInt(KEY_LAUNCH_COUNT, 0) + 1;
        prefs.edit().putInt(KEY_LAUNCH_COUNT, launches).apply();

        if (launches >= TARGET_LAUNCH_FOR_PROMPT && shouldPrompt()) {
            new Handler(Looper.getMainLooper()).postDelayed(this::promptRating, 2500);
        }
    }

    /**
     * Called on round completion / milestone.
     */
    public void notifyGameCompleted(boolean isHighScore) {
        if (activity == null || prefs == null) return;

        int games = prefs.getInt(KEY_GAMES_PLAYED, 0) + 1;
        prefs.edit().putInt(KEY_GAMES_PLAYED, games).apply();

        if ((games == 3 || isHighScore) && shouldPrompt()) {
            new Handler(Looper.getMainLooper()).postDelayed(this::promptRating, 1500);
        }
    }

    private boolean shouldPrompt() {
        if (prefs == null || prefs.getBoolean(KEY_DONT_SHOW_AGAIN, false)) {
            return false;
        }

        int promptCount = prefs.getInt(KEY_PROMPT_COUNT, 0);
        if (promptCount >= MAX_PROMPTS_LIFETIME) {
            prefs.edit().putBoolean(KEY_DONT_SHOW_AGAIN, true).apply();
            return false;
        }

        long lastPrompt = prefs.getLong(KEY_LAST_PROMPT_TIME, 0L);
        long now = System.currentTimeMillis();
        if (lastPrompt > 0 && (now - lastPrompt < COOLDOWN_DAYS_MS)) {
            return false;
        }

        return true;
    }

    /**
     * Launches the automatic native in-app review flow.
     * Failed or offline requests do NOT consume lifetime attempts or cooldown.
     */
    public void promptRating() {
        if (!isActivityAlive() || isRequestInFlight || !shouldPrompt()) return;

        isRequestInFlight = true;
        activity.runOnUiThread(() -> {
            try {
                ReviewManager manager = ReviewManagerFactory.create(activity);
                Task<ReviewInfo> request = manager.requestReviewFlow();
                request.addOnCompleteListener(task -> {
                    if (task.isSuccessful() && isActivityAlive()) {
                        recordPromptShown();
                        ReviewInfo reviewInfo = task.getResult();
                        Task<Void> flow = manager.launchReviewFlow(activity, reviewInfo);
                        flow.addOnCompleteListener(flowTask -> {
                            isRequestInFlight = false;
                            Log.i(TAG, "Native In-App Review flow finished");
                        });
                    } else {
                        isRequestInFlight = false;
                        Log.d(TAG, "In-App review flow request omitted (attempt preserved): " + task.getException());
                    }
                });
            } catch (Throwable t) {
                isRequestInFlight = false;
                Log.w(TAG, "In-App Review exception (attempt preserved): " + t.getMessage());
            }
        });
    }

    /**
     * Direct manual trigger for an explicit "Rate Us" button in toolbar, settings, or menu.
     * Attempts native In-App Review first; if suppressed by quota/test-track (< 500ms) or error,
     * opens the Google Play Store listing so the button is never dead.
     */
    public void launchDirectly() {
        if (!isActivityAlive()) return;
        activity.runOnUiThread(() -> {
            try {
                ReviewManager manager = ReviewManagerFactory.create(activity);
                Task<ReviewInfo> request = manager.requestReviewFlow();
                request.addOnCompleteListener(task -> {
                    if (task.isSuccessful() && isActivityAlive()) {
                        ReviewInfo reviewInfo = task.getResult();
                        long launchStartMs = SystemClock.elapsedRealtime();
                        manager.launchReviewFlow(activity, reviewInfo)
                                .addOnCompleteListener(flowTask -> {
                                    long elapsedMs = SystemClock.elapsedRealtime() - launchStartMs;
                                    if (elapsedMs < SUPPRESSED_FLOW_THRESHOLD_MS && isActivityAlive()) {
                                        Log.d(TAG, "In-App Review suppressed (" + elapsedMs + "ms); opening Play Store.");
                                        launchMarketIntent();
                                    }
                                });
                    } else {
                        launchMarketIntent();
                    }
                });
            } catch (Throwable t) {
                launchMarketIntent();
            }
        });
    }

    private void launchMarketIntent() {
        if (!isActivityAlive()) return;
        String pkg = activity.getPackageName();
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + pkg));
            intent.addFlags(Intent.FLAG_ACTIVITY_NO_HISTORY | Intent.FLAG_ACTIVITY_NEW_DOCUMENT | Intent.FLAG_ACTIVITY_MULTIPLE_TASK);
            activity.startActivity(intent);
        } catch (Exception e) {
            try {
                Intent webIntent = new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=" + pkg));
                activity.startActivity(webIntent);
            } catch (Exception ignored) {}
        }
    }
}
