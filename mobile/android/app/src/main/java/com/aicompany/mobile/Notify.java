package com.aicompany.mobile;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 작업 알림. PC의 세션 목록(/remote/sessions)을 받아 지난번과 비교해
 * "작업 완료"(작업 중 → 대기), "답 필요"(답·승인 대기 0 → 1 이상), "오류"(오류가 아님 → 오류)를 휴대폰 알림으로 띄운다.
 *
 * 받는 방식(사용자가 휴대폰 메뉴 > 작업 알림에서 고름):
 *  off      알림 끄기
 *  app      앱이 켜져 있을 때(화면·백그라운드 모두). 화면을 보는 동안은 PC 변화를 바로 받고,
 *           백그라운드에서는 Android가 앱 실행을 얼리므로 작업 예약으로 약 1분마다 확인한다(상시 실행 권한 없이).
 *  periodic 앱을 닫아도 확인. 앱이 살아 있는 동안은 app 처럼 바로 받고, 닫은 뒤에는 고른 간격(15분 이상)마다 확인한다.
 *
 * 더 고르는 것: 알릴 일(완료·답 필요·오류), 확인 간격, 조용한 시간(그 시간에는 소리·진동 없이 알림만 쌓는다).
 * 상시 실행(포그라운드 서비스)·휴대폰 켤 때 자동 시작은 쓰지 않는다(Play 프로텍트가 차단).
 */
final class Notify {
    private Notify() {}

    static final String OFF = "off", APP = "app", PERIODIC = "periodic";
    static final String CHANNEL_WORK = "work", CHANNEL_QUIET = "work_quiet";
    private static final int JOB_ID = 4701, TEST_ID = 4702;
    /**
     * 앱을 닫은 뒤 확인 간격(분). 사용자가 이 사이에서 마음대로 정한다.
     * Android 의 반복 예약은 15분보다 자주 돌지 않으므로, 15분보다 짧으면 한 번짜리 예약을 확인할 때마다 다시 건다(scheduleAfter).
     */
    static final int MIN_INTERVAL = 1, MAX_INTERVAL = 24 * 60, PERIODIC_MIN = 15;
    /** 알릴 일의 이름(설정 키). */
    static final String DONE = "done", ASK = "ask", ERROR = "error";
    /** 화면을 보고 있을 때는 알리지 않는다(MainActivity가 켜고 끈다). */
    static volatile boolean foreground;

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("notify", Context.MODE_PRIVATE); }
    static String mode(Context c) {
        String m = prefs(c).getString("mode", OFF);
        if ("live".equals(m)) return APP; // 0.8.22의 '상시 연결'은 없앴다(Play 프로텍트 차단 방지). 앱이 켜져 있을 때 방식으로 이어 간다.
        return APP.equals(m) || PERIODIC.equals(m) ? m : OFF;
    }

    static int interval(Context c) {
        return clampInterval(prefs(c).getInt("interval", PERIODIC_MIN));
    }

    static int clampInterval(int minutes) {
        return Math.max(MIN_INTERVAL, Math.min(MAX_INTERVAL, minutes));
    }

    /** 이 일을 알릴지(기본은 모두 알림). */
    static boolean wants(Context c, String kind) { return prefs(c).getBoolean("on_" + kind, true); }

    /** 지금이 조용한 시간인지. 시작과 끝이 같으면 조용한 시간이 없는 것으로 본다. 밤을 넘는 시간(23시~7시)도 된다. */
    static boolean quietNow(Context c) {
        SharedPreferences p = prefs(c);
        if (!p.getBoolean("quiet", false)) return false;
        int from = p.getInt("quietFrom", 23), to = p.getInt("quietTo", 7);
        int hour = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY);
        if (from == to) return false;
        return from < to ? hour >= from && hour < to : hour >= from || hour < to;
    }

    /** 메뉴 › 작업 알림이 그리는 지금 설정. */
    static JSONObject state(Context c) {
        SharedPreferences p = prefs(c);
        try {
            return new JSONObject().put("mode", mode(c)).put("allowed", allowed(c)).put("interval", interval(c)).put("minInterval", MIN_INTERVAL).put("maxInterval", MAX_INTERVAL)
                    .put(DONE, wants(c, DONE)).put(ASK, wants(c, ASK)).put(ERROR, wants(c, ERROR))
                    .put("quiet", p.getBoolean("quiet", false)).put("quietFrom", p.getInt("quietFrom", 23)).put("quietTo", p.getInt("quietTo", 7))
                    .put("checkedAt", p.getLong("checkedAt", 0)).put("checkOk", p.getBoolean("checkOk", false));
        } catch (Exception e) { return new JSONObject(); }
    }

    /** 메뉴에서 바꾼 설정(있는 값만). 확인 간격이 바뀌면 예약을 다시 맞춘다. */
    static void setOptions(Context c, JSONObject o) {
        SharedPreferences.Editor e = prefs(c).edit();
        boolean reschedule = false;
        if (o.has("interval")) {
            int minutes = clampInterval(o.optInt("interval", PERIODIC_MIN));
            reschedule = minutes != interval(c);
            e.putInt("interval", minutes);
        }
        for (String kind : new String[]{DONE, ASK, ERROR}) if (o.has(kind)) e.putBoolean("on_" + kind, o.optBoolean(kind, true));
        if (o.has("quiet")) e.putBoolean("quiet", o.optBoolean("quiet"));
        if (o.has("quietFrom")) e.putInt("quietFrom", Math.max(0, Math.min(23, o.optInt("quietFrom", 23))));
        if (o.has("quietTo")) e.putInt("quietTo", Math.max(0, Math.min(23, o.optInt("quietTo", 7))));
        e.apply();
        if (reschedule) apply(c);
    }

    /** 마지막으로 PC에 물어본 때와 닿았는지(메뉴에 보인다). */
    static void markChecked(Context c, boolean ok) {
        prefs(c).edit().putLong("checkedAt", System.currentTimeMillis()).putBoolean("checkOk", ok).apply();
    }

    static boolean allowed(Context c) {
        if (Build.VERSION.SDK_INT >= 33 && c.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false;
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        return nm == null || nm.areNotificationsEnabled();
    }

    /** 방식을 바꾸고 그에 맞게 예약 작업을 켜고 끈다. 지난 비교 기준은 지워 바꾼 직후 옛 변화로 알리지 않게 한다. */
    static void setMode(Context c, String mode) {
        if (!APP.equals(mode) && !PERIODIC.equals(mode)) mode = OFF;
        prefs(c).edit().putString("mode", mode).remove("last").apply();
        apply(c);
    }

    /** 저장된 방식대로 백그라운드 확인을 맞춘다(앱을 열 때·방식을 바꿀 때 부른다). 휴대폰을 켤 때 자동 시작은 하지 않는다(Play 프로텍트 차단 방지). */
    static void apply(Context c) {
        String mode = Store.paired(c) ? mode(c) : OFF;
        JobScheduler jobs = c.getSystemService(JobScheduler.class);
        if (PERIODIC.equals(mode) && interval(c) < PERIODIC_MIN) scheduleAfter(c, interval(c));
        else if (PERIODIC.equals(mode)) {
            JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, NotifyJob.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPeriodic(interval(c) * 60_000L).build();
            if (jobs != null) jobs.schedule(job);
        } else if (APP.equals(mode)) scheduleSoon(c);
        else if (jobs != null) jobs.cancel(JOB_ID);
        AppWatcher.sync(c);
    }

    /** "앱이 켜져 있을 때" 방식의 백그라운드 확인: 약 1분 뒤 한 번 확인하고, 확인이 끝나면 다음 것을 다시 예약한다. */
    static void scheduleSoon(Context c) {
        JobScheduler jobs = c.getSystemService(JobScheduler.class);
        if (jobs == null) return;
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, NotifyJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setMinimumLatency(60_000L).setOverrideDeadline(5 * 60_000L).build();
        jobs.schedule(job);
    }

    /**
     * "앱을 닫아도 확인"을 15분보다 짧게 정했을 때: 약 minutes 분 뒤 한 번 확인하고, 확인이 끝나면 다음 것을 다시 건다(NotifyJob).
     * 늦어도 간격의 절반(최소 1분)이 더 지나면 돌게 한다. 휴대폰이 잠자기(Doze)에 들어가면 Android 가 더 늦출 수 있다.
     */
    static void scheduleAfter(Context c, int minutes) {
        JobScheduler jobs = c.getSystemService(JobScheduler.class);
        if (jobs == null) return;
        long wait = minutes * 60_000L;
        JobInfo job = new JobInfo.Builder(JOB_ID, new ComponentName(c, NotifyJob.class))
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setMinimumLatency(wait).setOverrideDeadline(wait + Math.max(60_000L, wait / 2)).build();
        jobs.schedule(job);
    }

    /** 확인할 때마다 다음 확인을 다시 거는 방식인지("앱이 켜져 있을 때", 또는 15분보다 짧은 "앱을 닫아도 확인"). */
    static boolean chained(Context c) {
        String mode = mode(c);
        return APP.equals(mode) || (PERIODIC.equals(mode) && interval(c) < PERIODIC_MIN);
    }

    /** chained 방식의 다음 확인을 건다. */
    static void scheduleNext(Context c) {
        if (APP.equals(mode(c))) scheduleSoon(c);
        else if (PERIODIC.equals(mode(c))) scheduleAfter(c, interval(c));
    }

    static void channels(Context c) {
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel work = new NotificationChannel(CHANNEL_WORK, "작업 알림", NotificationManager.IMPORTANCE_DEFAULT);
        work.setDescription("PC 세션의 작업 완료·답 필요·오류");
        nm.createNotificationChannel(work);
        NotificationChannel quiet = new NotificationChannel(CHANNEL_QUIET, "작업 알림 (조용한 시간)", NotificationManager.IMPORTANCE_LOW);
        quiet.setDescription("조용한 시간에 온 작업 알림. 소리·진동 없이 쌓아 둔다.");
        nm.createNotificationChannel(quiet);
    }

    /** 저장된 길(같은 Wi-Fi·Tailscale → NAS 중계)로 PC에 닿는 주소를 찾는다. 못 찾으면 null. */
    static String reach(Context c) {
        String fp = Store.fingerprint(c), token = Store.token(c);
        // 인증서 지문이 없으면(페어링이 덜 끝남) 아무 인증서나 믿게 되므로 뒤에서는 붙지 않는다.
        if (fp.isEmpty() || token.isEmpty()) return null;
        int port = Store.port(c);
        for (String host : Store.hosts(c)) {
            if (host.isEmpty()) continue;
            String base = "https://" + host + ":" + port;
            try { Net.post(base, "/remote/ping", new JSONObject(), new Net.Pinned(fp), token, 3000); return base; } catch (Exception ignored) {}
        }
        if (Store.hasRelay(c)) {
            try {
                int local = Tunnel.open(c, Store.relayHost(c), Store.relayPort(c), Store.relayPc(c), Store.relayDevice(c), Store.relayKey(c));
                String base = "https://127.0.0.1:" + local;
                Net.post(base, "/remote/ping", new JSONObject(), new Net.Pinned(fp), token, 8000);
                return base;
            } catch (Exception ignored) {}
        }
        return null;
    }

    /** 세션 목록을 받아 지난번과 비교해 알린다. 실패하면 false. */
    static synchronized boolean check(Context c, String base) {
        boolean ok;
        try {
            JSONObject list = Net.post(base, "/remote/sessions", new JSONObject(), new Net.Pinned(Store.fingerprint(c)), Store.token(c), 10000);
            compare(c, list.optJSONArray("sessions"));
            // PC 에 새 휴대폰 앱이 생겼으면 앱을 닫아 두어도 알린다.
            AppUpdate.seenPc(c, list.optJSONObject("mobileApp"));
            ok = true;
        } catch (Exception e) { ok = false; }
        markChecked(c, ok);
        return ok;
    }

    static void compare(Context c, JSONArray sessions) throws Exception {
        if (sessions == null) return;
        String saved = prefs(c).getString("last", "");
        JSONObject before = saved.isEmpty() ? null : new JSONObject(saved), now = new JSONObject();
        for (int i = 0; i < sessions.length(); i++) {
            JSONObject s = sessions.getJSONObject(i);
            String id = s.optString("id"), status = s.optString("status", "idle");
            int pending = s.optInt("pending", 0);
            boolean error = s.optBoolean("error", false);
            JSONObject last = s.optJSONObject("last");
            now.put(id, new JSONObject().put("status", status).put("pending", pending).put("error", error));
            if (before == null) continue; // 처음 확인할 때는 기준만 저장한다
            JSONObject old = before.optJSONObject(id);
            if (old == null) continue;
            String name = s.optString("name", "세션");
            String text = last != null && "assistant".equals(last.optString("role")) ? last.optString("text") : "";
            if (pending > 0 && old.optInt("pending", 0) == 0) {
                if (wants(c, ASK)) post(c, id, name + " · 답 필요", "답이나 승인을 기다리고 있습니다. 눌러서 확인하세요.", false);
            } else if (error && !old.optBoolean("error", false)) {
                if (wants(c, ERROR)) post(c, id, name + " · 오류", text.isEmpty() ? "오류로 멈췄습니다. 눌러서 확인하세요." : text, false);
            } else if (!"idle".equals(old.optString("status", "idle")) && "idle".equals(status) && !error) {
                if (wants(c, DONE)) post(c, id, name + " · 작업 완료", text.isEmpty() ? "작업을 마쳤습니다." : text, false);
            }
        }
        prefs(c).edit().putString("last", now.toString()).apply();
    }

    /** 메뉴의 "시험 알림": 화면을 보고 있어도 지금 설정(조용한 시간 포함)대로 한 번 띄운다. 띄웠으면 true. */
    static boolean test(Context c) {
        if (!allowed(c)) return false;
        post(c, null, "Ensemble 시험 알림", quietNow(c) ? "조용한 시간이라 소리·진동 없이 왔습니다." : "작업 알림이 이렇게 옵니다.", true);
        return true;
    }

    /** session 이 null 이면 눌렀을 때 앱만 연다. force 면 화면을 보고 있어도 띄운다(시험 알림). */
    static void post(Context c, String session, String title, String text, boolean force) {
        if ((foreground && !force) || !allowed(c)) return;
        channels(c);
        Intent open = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        if (session != null) open.putExtra("session", session);
        int id = session == null ? TEST_ID : session.hashCode();
        String channel = quietNow(c) ? CHANNEL_QUIET : CHANNEL_WORK;
        PendingIntent tap = PendingIntent.getActivity(c, id, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        if (text.length() > 300) text = text.substring(0, 300) + "…";
        // 잠금 화면에는 AI 응답 내용 없이 "작업 알림"만 보인다(응답에 비밀값이 섞일 수 있음).
        Notification locked = new Notification.Builder(c, channel).setSmallIcon(R.drawable.ic_notify).setContentTitle("Ensemble 작업 알림").setContentText("잠금을 풀면 내용을 볼 수 있습니다.").build();
        Notification n = new Notification.Builder(c, channel).setSmallIcon(R.drawable.ic_notify).setContentTitle(title).setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text)).setContentIntent(tap).setAutoCancel(true).setGroup("work")
                .setVisibility(Notification.VISIBILITY_PRIVATE).setPublicVersion(locked).build();
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        try { if (nm != null) nm.notify(id, n); } catch (SecurityException ignored) {}
    }

    /** 앱이 살아 있는 동안 바로 받는 방식인지("앱이 켜져 있을 때"와 "앱을 닫아도 확인" 모두). */
    static boolean live(String mode) { return APP.equals(mode) || PERIODIC.equals(mode); }

    /** 앱이 살아 있는 동안: PC 변화를 기다렸다가(/remote/wait) 바로 확인한다. "앱을 닫아도 확인"에서도 앱이 켜져 있으면 이렇게 받는다. */
    static final class AppWatcher {
        private static Thread thread;
        static synchronized void sync(Context c) {
            boolean want = live(mode(c)) && Store.paired(c);
            if (want && (thread == null || !thread.isAlive())) {
                Context app = c.getApplicationContext();
                thread = new Thread(() -> loop(app), "ensemble-notify");
                thread.setDaemon(true);
                thread.start();
            }
        }
    }

    /** PC 변화를 기다렸다 확인하는 반복(앱이 켜져 있는 동안). 알림을 끄면 끝난다. */
    static void loop(Context c) {
        String base = null;
        long gen = -1;
        while (live(mode(c))) {
            try {
                if (base == null) { base = reach(c); if (base == null) { Thread.sleep(60_000); continue; } if (!check(c, base)) { base = null; continue; } }
                JSONObject w = Net.post(base, "/remote/wait", new JSONObject().put("gen", Math.max(gen, 0)), new Net.Pinned(Store.fingerprint(c)), Store.token(c), 30000);
                long next = w.optLong("gen", gen);
                if (next != gen) { gen = next; if (!check(c, base)) base = null; }
            } catch (InterruptedException e) { return; }
            catch (Exception e) { base = null; try { Thread.sleep(15_000); } catch (InterruptedException x) { return; } }
        }
    }
}
