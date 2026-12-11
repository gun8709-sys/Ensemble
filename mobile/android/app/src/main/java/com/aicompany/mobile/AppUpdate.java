package com.aicompany.mobile;

import android.app.DownloadManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import org.json.JSONObject;

/**
 * 휴대폰 앱 새 버전(APK) 알림과 받는 상태.
 * 새 앱은 두 곳에서 온다: 연결된 PC(개발 PC 의 .build/mobile/Ensemble.apk)와 NAS 에 올린 새 앱(화면 패치 통로).
 * 새 버전을 처음 보면 휴대폰 알림을 버전마다 한 번 띄우고(눌러서 받기), 앱 화면에는 알림 막대와 메뉴 단추가 보인다.
 * 받은 APK 는 MainActivity 가 크기·해시·서명을 확인해 다운로드 폴더에 저장하고, 다운로드 폴더를 연다.
 */
final class AppUpdate {
    private AppUpdate() {}

    static final String CHANNEL = "app_update", CHANNEL_PROGRESS = "app_download";
    /** 알림을 눌러 앱을 열면 새 앱을 받는다. */
    static final String EXTRA_DOWNLOAD = "appDownload";
    private static final int OFFER_ID = 4801, PROGRESS_ID = 4802, DONE_ID = 4803;
    private static final long MAX_SIZE = 200L * 1024 * 1024;

    /** 지금 받는 중인지와 몇 % 받았는지(화면의 알림 막대·메뉴가 본다). */
    static volatile boolean downloading;
    static volatile int progress;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("appupdate", Context.MODE_PRIVATE); }

    static boolean validVersion(String version) { return version != null && version.matches("\\d{1,5}(\\.\\d{1,5}){0,3}"); }

    /**
     * PC 가 알려 준 휴대폰 앱 정보(/remote/hello·/remote/sessions 의 mobileApp). 지금 앱보다 새것이면 적어 두고, 처음 보는 버전이면 알린다.
     * PC 에 없거나 지금 앱보다 새것이 아니면 지운다.
     */
    static void seenPc(Context c, JSONObject app) {
        boolean usable = app != null && app.optInt("versionCode", 0) > BuildConfig.VERSION_CODE && validVersion(app.optString("version"))
                && app.optString("sha256").matches("[0-9a-f]{64}") && app.optLong("size", 0) > 0 && app.optLong("size", 0) <= MAX_SIZE;
        SharedPreferences.Editor e = prefs(c).edit();
        if (!usable) { e.remove("pcVersion").remove("pcCode").remove("pcSize").remove("pcSha").apply(); return; }
        e.putString("pcVersion", app.optString("version")).putInt("pcCode", app.optInt("versionCode")).putLong("pcSize", app.optLong("size")).putString("pcSha", app.optString("sha256")).apply();
        offer(c);
    }

    /** 받을 수 있는 가장 새 앱 {version, code, source: pc|nas}. 없으면 null. 같은 버전이면 PC 에서 받는다(더 빠르다). */
    static JSONObject best(Context c) {
        SharedPreferences p = prefs(c), patch = Patch.prefs(c);
        int pc = p.getInt("pcCode", 0), nas = patch.getInt("shellCode", 0);
        if (pc <= BuildConfig.VERSION_CODE) pc = 0;
        if (nas <= BuildConfig.VERSION_CODE) nas = 0;
        try {
            if (pc > 0 && pc >= nas) return new JSONObject().put("version", p.getString("pcVersion", "")).put("code", pc).put("source", "pc");
            if (nas > 0) return new JSONObject().put("version", patch.getString("shellVersion", "")).put("code", nas).put("source", "nas");
        } catch (Exception ignored) {}
        return null;
    }

    /** 화면에 보낼 상태: 새 앱이 있으면 version·source, 이미 받아 다운로드 폴더에 두었으면 saved, 받는 중이면 downloading·progress. */
    static JSONObject info(Context c) {
        JSONObject out = best(c);
        if (out == null) out = new JSONObject();
        try {
            if (out.has("code") && prefs(c).getInt("savedCode", 0) == out.optInt("code")) out.put("saved", true);
            out.put("downloading", downloading);
            if (downloading) out.put("progress", progress);
        } catch (Exception ignored) {}
        return out;
    }

    /** 새 앱을 처음 보면 휴대폰 알림을 띄운다(버전마다 한 번). 알림이 막혀 있으면 다음에 다시 본다. */
    static void offer(Context c) {
        JSONObject best = best(c);
        if (best == null || downloading) return;
        int code = best.optInt("code");
        SharedPreferences p = prefs(c);
        if (p.getInt("notified", 0) >= code || !Notify.allowed(c)) return;
        p.edit().putInt("notified", code).apply();
        channels(c);
        Intent open = new Intent(c, MainActivity.class).putExtra(EXTRA_DOWNLOAD, true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(c, OFFER_ID, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String from = "pc".equals(best.optString("source")) ? "연결된 PC에" : "NAS에";
        String text = from + " 새 앱이 있습니다. 누르면 받아서 다운로드 폴더를 엽니다.";
        Notification n = new Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_notify)
                .setContentTitle("휴대폰 앱 새 버전 " + best.optString("version")).setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(tap).setAutoCancel(true)
                .addAction(new Notification.Action.Builder(null, "다운로드", tap).build()).build();
        show(c, OFFER_ID, n);
    }

    /** 받는 동안 진행률(알림 줄). */
    static void progress(Context c, String version, int percent) {
        progress = percent;
        if (!Notify.allowed(c)) return;
        channels(c);
        Notification n = new Notification.Builder(c, CHANNEL_PROGRESS).setSmallIcon(R.drawable.ic_notify)
                .setContentTitle("휴대폰 앱 " + version + " 받는 중").setContentText(percent + "%")
                .setProgress(100, percent, false).setOngoing(true).setOnlyAlertOnce(true).build();
        show(c, PROGRESS_ID, n);
    }

    /** 다 받아 다운로드 폴더에 저장했다. 알림을 누르면 다운로드 폴더가 열린다(앱을 보고 있지 않을 때를 위해). */
    static void done(Context c, String name, int code) {
        prefs(c).edit().putInt("savedCode", code).apply();
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm != null) { nm.cancel(PROGRESS_ID); nm.cancel(OFFER_ID); }
        if (!Notify.allowed(c)) return;
        channels(c);
        PendingIntent tap = PendingIntent.getActivity(c, DONE_ID, downloadsIntent(), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        String text = "다운로드 폴더의 '" + name + "'을 눌러 설치하세요. 처음 한 번은 그 앱(내 파일 등)에 '이 출처의 앱 설치 허용'을 켜야 합니다.";
        Notification n = new Notification.Builder(c, CHANNEL).setSmallIcon(R.drawable.ic_notify)
                .setContentTitle("새 앱을 받았습니다").setContentText("눌러서 다운로드 폴더 열기")
                .setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(tap).setAutoCancel(true).build();
        show(c, DONE_ID, n);
    }

    /** 받다가 멈췄다. 진행 알림만 걷는다(이유는 화면에 알린다). */
    static void failed(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(PROGRESS_ID);
    }

    /** 안드로이드의 다운로드 폴더(파일 앱)를 여는 인텐트. */
    static Intent downloadsIntent() {
        return new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    private static void channels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel offer = new NotificationChannel(CHANNEL, "앱 업데이트", NotificationManager.IMPORTANCE_DEFAULT);
        offer.setDescription("휴대폰 앱 새 버전 알림과 받기 완료");
        nm.createNotificationChannel(offer);
        NotificationChannel download = new NotificationChannel(CHANNEL_PROGRESS, "앱 업데이트 받는 중", NotificationManager.IMPORTANCE_LOW);
        download.setDescription("새 앱을 받는 동안의 진행률");
        nm.createNotificationChannel(download);
    }

    private static void show(Context c, int id, Notification n) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        try { if (nm != null) nm.notify(id, n); } catch (SecurityException ignored) {}
    }
}
