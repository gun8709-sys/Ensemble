package com.aicompany.mobile;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONObject;

/**
 * 페어링한 PC에 접속해 Ensemble 모바일 화면(PC가 내려주는 웹 화면)을 띄운다.
 * 저장된 주소(같은 Wi-Fi, Tailscale)를 차례로 시도하고, 인증서 지문이 맞는 PC에만 붙는다.
 */
public class MainActivity extends AppCompatActivity {
    private FrameLayout root;
    private WebView web;
    private String base;
    private ValueCallback<Uri[]> pendingFiles;
    private volatile int attempt;
    /** 작업 알림을 눌러 열었을 때 바로 보여 줄 세션. */
    private String pendingSession;
    /** 연결하는 동안 보이는 로딩 화면. 웹 화면이 처음 그려지면 걷는다. */
    private Ui.Loading loading;
    /** 같은 Wi-Fi·Tailscale 주소에 먼저 물어보고, 이만큼 답이 없으면 NAS 중계에도 함께 묻는다. */
    private static final long RELAY_HEAD_START = 1200;

    private final ActivityResultLauncher<Intent> picker = registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), r -> {
        if (pendingFiles == null) return;
        ArrayList<Uri> picked = new ArrayList<>();
        Intent data = r.getData();
        if (r.getResultCode() == RESULT_OK && data != null) {
            if (data.getClipData() != null) for (int i = 0; i < data.getClipData().getItemCount(); i++) picked.add(data.getClipData().getItemAt(i).getUri());
            else if (data.getData() != null) picked.add(data.getData());
        }
        pendingFiles.onReceiveValue(picked.isEmpty() ? null : picked.toArray(new Uri[0]));
        pendingFiles = null;
    });

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        if (!Store.paired(this)) { startActivity(new Intent(this, PairActivity.class)); finish(); return; }
        Ui.init(this);
        root = new FrameLayout(this);
        root.setBackgroundColor(Ui.BG);
        Ui.fitSystemBars(root);
        setContentView(root);
        // WebView 는 만드는 데 시간이 걸린다. 로딩 화면이 먼저 그려진 뒤(첫 프레임 다음)에 만든다.
        android.view.Choreographer.getInstance().postFrameCallback(frame -> handler.post(this::ensureWeb));
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (web != null && web.getParent() != null && web.canGoBack()) web.goBack(); else finish();
            }
        });
        pendingSession = sessionOf(getIntent());
        pendingAppDownload = wantsAppDownload(getIntent());
        // 지난번에 받아 둔 화면 패치는 앱을 새로 열 때 켠다(처음 뜰 때까지 시험 중).
        Patch.activateStaged(this);
        Notify.apply(this);
        // 원격 디버깅을 켜 둔 채 앱을 닫았다가 다시 열었으면 서비스를 다시 띄운다.
        RemoteAdbService.restore(this);
        connect();
        watchNetwork();
    }

    private android.net.ConnectivityManager.NetworkCallback networkCallback;
    private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable quietReconnect = () -> { if (base != null) connect(true); };
    /** Wi-Fi↔LTE처럼 네트워크가 바뀌면 길을 다시 고른다(집이면 PC로 바로, 밖이면 NAS 중계로). */
    private void watchNetwork() {
        android.net.ConnectivityManager cm = getSystemService(android.net.ConnectivityManager.class);
        if (cm == null) return;
        networkCallback = new android.net.ConnectivityManager.NetworkCallback() {
            private android.net.Network current;
            @Override public void onAvailable(android.net.Network network) {
                if (current != null && !current.equals(network)) { handler.removeCallbacks(quietReconnect); handler.postDelayed(quietReconnect, 1500); }
                current = network;
            }
        };
        try { cm.registerDefaultNetworkCallback(networkCallback); } catch (Exception ignored) { networkCallback = null; }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private WebView createWebView() {
        WebView w = new WebView(this);
        // 웹 화면이 그려지기 전 잠깐도 화면 바탕색과 같게 둔다(까만 화면이 비치지 않게).
        w.setBackgroundColor(Ui.BG);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        WebView.setWebContentsDebuggingEnabled((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0);
        w.addJavascriptInterface(new Bridge(), "EnsembleApp");
        w.setWebViewClient(new WebViewClient() {
            @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                if (Net.matches(error.getCertificate(), Store.fingerprint(MainActivity.this))) handler.proceed(); else handler.cancel();
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (base != null && url.startsWith(base + "/")) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl())); } catch (ActivityNotFoundException ignored) {}
                return true;
            }
            /** 받아 둔 화면 패치를 쓰는 연결이면 /m/… 을 휴대폰의 파일로 준다(Patch.serve). 나머지는 PC 에서 받는다. */
            @Override public android.webkit.WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return Patch.serve(MainActivity.this, base, request);
            }
            @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showMessage("PC 연결이 끊겼습니다", "길이 잠깐 끊겼습니다. 고양이들이 문서를 든 채 기다리고 있어요.", null, String.valueOf(error.getDescription()), RETRY);
            }
            /** 웹 화면이 처음 그려졌다. 웹 화면의 로딩 화면이 같은 자리에서 이어받는다. */
            @Override public void onPageCommitVisible(WebView view, String url) {
                revealPage();
            }
        });
        w.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try { picker.launch(i); } catch (ActivityNotFoundException e) { pendingFiles = null; return false; }
                return true;
            }
        });
        return w;
    }

    /** 연결 실패 화면의 종류: 다시 연결해 볼 수 있음 · PC 가 꺼져 있음(켜기 실패) · 페어링이 끊김. */
    private static final int RETRY = 0, WAKE = 1, UNPAIRED = 2;
    /** 저절로 다시 연결하기까지 기다리는 초. 실패할수록 길게 (마지막 값을 계속 쓴다). */
    private static final int[] RETRY_STEPS = {10, 20, 30, 60};
    /** 연결 실패 화면이 떠 있고 저절로 다시 연결해 보는 중이다. */
    private boolean stranded;
    private int retryWait, retryRound;
    private android.widget.TextView retryNote, reasonView;
    private final Runnable retryTick = new Runnable() {
        @Override public void run() {
            if (!stranded || retryNote == null || !retryNote.isAttachedToWindow()) return;
            if (retryWait > 0) {
                retryNote.setText(retryWait + "초 뒤 저절로 다시 연결해 봅니다");
                retryWait--;
                handler.postDelayed(this, 1000);
                return;
            }
            retryNote.setText("다시 연결해 보는 중…");
            retryRound++;
            connect(true);
        }
    };

    /** 저절로 다시 연결해 봤지만 닿지 않았다. 까닭을 바꾸고 조금 더 기다렸다가 다시 해 본다. */
    private void retryLater(String why) {
        if (!stranded) return;
        if (why != null && !why.isEmpty() && reasonView != null) reasonView.setText(why);
        retryWait = RETRY_STEPS[Math.min(retryRound, RETRY_STEPS.length - 1)];
        handler.removeCallbacks(retryTick);
        handler.post(retryTick);
    }

    private void showMessage(String title, String detail) { showMessage(title, detail, null, null, RETRY); }

    /** 안내 화면(연결 끊김·페어링 풀림·PC 켜기)의 가운데 칸. 폴드를 접고 펴면 onConfigurationChanged 가 너비를 다시 맞춘다. */
    private LinearLayout messageCol;

    /** 안내 화면 가운데 칸의 너비: 화면 너비에서 양옆 여백을 뺀 값, 넓어도 420dp 까지. */
    private int messageColWidth(int screenWidthDp) {
        return Math.min(Ui.dp(this, screenWidthDp) - Ui.dp(this, 24) * 2, Ui.dp(this, 420));
    }

    /**
     * PC 에 닿지 못했을 때의 화면. 휴대폰 화면과 같은 테마 바탕 위에 끊긴 길과 기다리는 고양이 그림, 짧은 설명,
     * 확인할 것(checks), 기술적인 까닭(reason)을 보이고, 큰 단추(다시 연결 또는 다시 페어링)와 그림 단추(PC 켜기·새 앱·연결 설정)를 둔다.
     * 다시 연결해 볼 수 있으면 10·20·30·60초 간격으로 저절로 다시 연결해 본다(앱이 뒤로 가 있는 동안은 쉰다).
     */
    private void showMessage(String title, String lead, String[] checks, String reason, int kind) {
        loading = null;
        root.removeAllViews();
        handler.removeCallbacks(retryTick);
        stranded = kind != UNPAIRED;
        android.widget.ScrollView scroll = new android.widget.ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackground(new Ui.Glow());
        LinearLayout outer = new LinearLayout(this);
        outer.setOrientation(LinearLayout.VERTICAL);
        outer.setGravity(android.view.Gravity.CENTER);
        int pad = Ui.dp(this, 24);
        outer.setPadding(pad, pad, pad, pad);
        scroll.addView(outer, new FrameLayout.LayoutParams(-1, -2));
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(android.view.Gravity.CENTER_HORIZONTAL);
        LinearLayout.LayoutParams colLp = new LinearLayout.LayoutParams(messageColWidth(getResources().getConfiguration().screenWidthDp), -2);
        outer.addView(col, colLp);
        messageCol = col;

        CatScene scene = new CatScene(this);
        scene.setPcOff(kind == WAKE);
        col.addView(scene, centered(-2, 0));

        android.widget.TextView head = new android.widget.TextView(this);
        head.setText(title);
        head.setTextSize(21);
        head.setTypeface(android.graphics.Typeface.DEFAULT_BOLD);
        head.setTextColor(Ui.TEXT);
        head.setGravity(android.view.Gravity.CENTER);
        col.addView(head, centered(-1, 14));
        if (lead != null && !lead.isEmpty()) {
            android.widget.TextView words = new android.widget.TextView(this);
            words.setText(lead);
            words.setTextSize(14.5f);
            words.setTextColor(Ui.MUTED);
            words.setGravity(android.view.Gravity.CENTER);
            words.setLineSpacing(0, 1.3f);
            col.addView(words, centered(-1, 6));
        }
        if (checks != null && checks.length > 0) col.addView(Ui.checklist(this, checks), centered(-1, 18));
        reasonView = null;
        if (reason != null && !reason.trim().isEmpty()) {
            reasonView = new android.widget.TextView(this);
            reasonView.setText(reason.trim());
            reasonView.setTextSize(12);
            reasonView.setTextColor(Ui.MUTED);
            reasonView.setAlpha(0.85f);
            reasonView.setTypeface(android.graphics.Typeface.MONOSPACE);
            reasonView.setGravity(android.view.Gravity.CENTER);
            reasonView.setMaxLines(3);
            reasonView.setEllipsize(android.text.TextUtils.TruncateAt.END);
            col.addView(reasonView, centered(-1, 10));
        }

        if (kind == UNPAIRED) col.addView(Ui.primary(this, Ui.ICON_PAIR, "다시 페어링", v -> repair()), centered(-1, 22));
        else col.addView(Ui.primary(this, Ui.ICON_RETRY, "다시 연결", v -> connect()), centered(-1, 22));
        retryNote = null;
        if (stranded) {
            retryNote = new android.widget.TextView(this);
            retryNote.setTextSize(12.5f);
            retryNote.setTextColor(Ui.MUTED);
            retryNote.setGravity(android.view.Gravity.CENTER);
            col.addView(retryNote, centered(-1, 10));
        }

        LinearLayout icons = new LinearLayout(this);
        icons.setOrientation(LinearLayout.HORIZONTAL);
        icons.setGravity(android.view.Gravity.CENTER);
        // PC가 꺼져 있을 때: 집 NAS 중계가 PC에 켜기 신호(매직 패킷)를 보낸다.
        if (kind != UNPAIRED && Store.hasRelay(this)) col.addView(Ui.primary(this, Ui.ICON_POWER, "PC 켜기", v -> wake()), centered(-1, 10));
        // 구버전 앱이라 PC와 맞지 않을 수도 있어, 연결이 안 될 때도 새 버전을 받을 수 있게 한다(PC 또는 NAS 중계에서).
        if (kind != UNPAIRED && Store.paired(this)) addRound(icons, Ui.round(this, Ui.ICON_DOWNLOAD, "새 앱 받기 · PC나 NAS에서 휴대폰 앱 새 버전을 받습니다", v -> downloadUpdate()));
        addRound(icons, Ui.round(this, Ui.ICON_LINK, "연결 설정 · 주소를 보고 다른 PC와 페어링합니다", v -> settings()));
        col.addView(icons, centered(-2, 18));

        root.addView(scroll, new FrameLayout.LayoutParams(-1, -1));
        if (stranded) {
            retryWait = RETRY_STEPS[Math.min(retryRound, RETRY_STEPS.length - 1)];
            handler.post(retryTick);
        }
    }

    private LinearLayout.LayoutParams centered(int width, int topDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(width, -2);
        lp.topMargin = Ui.dp(this, topDp);
        lp.gravity = android.view.Gravity.CENTER_HORIZONTAL;
        return lp;
    }

    private void addRound(LinearLayout row, android.view.View button) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(Ui.dp(this, 52), Ui.dp(this, 52));
        if (row.getChildCount() > 0) lp.leftMargin = Ui.dp(this, 16);
        row.addView(button, lp);
    }

    /** NAS 중계에 PC 켜기를 부탁하고, 켜질 때까지(최대 약 3분) 다시 연결해 본다. */
    private void wake() {
        if (!Store.paired(this) || !Store.hasRelay(this)) {
            say("PC가 켜져 있을 때 NAS 중계를 설정하고 휴대폰을 다시 연결하세요.");
            return;
        }
        handler.removeCallbacks(quietReconnect);
        base = null;
        final int mine = ++attempt;
        String pc = Store.computer(this);
        String name = pc.isEmpty() ? "PC" : pc;
        showProgress(name + "에 켜기 신호를 보내는 중…");
        new Thread(() -> {
            String reply;
            try { reply = Tunnel.wake(Store.relayLanHost(this), Store.relayHost(this), Store.relayPort(this), Store.relayPc(this), Store.relayDevice(this), Store.relayKey(this)); }
            catch (Exception e) { reply = "FAIL " + e.getMessage(); }
            final String r = reply;
            if ("ON".equals(r)) { runOnUiThread(() -> { if (mine == attempt) connect(); }); return; }
            if (!"OK".equals(r) && !"WAIT".equals(r)) {
                String why = "ERR NOMAC".equals(r) ? "NAS 중계가 이 PC의 랜카드 주소를 아직 모릅니다. PC를 한 번 켜서 Ensemble이 집 네트워크에서 NAS 중계에 연결되게 하세요."
                        : r.startsWith("FAIL") ? "NAS 중계에 연결하지 못했습니다. " + r.substring(4).trim()
                        : "NAS 중계가 요청을 받지 않았습니다. 이 휴대폰이 PC에서 연결이 끊겼거나, PC가 아직 이 휴대폰을 중계에 알리지 않았습니다. PC가 켜져 있을 때 앱을 한 번 열어 주세요.";
                runOnUiThread(() -> { if (mine == attempt) showMessage("PC를 켜지 못했습니다", why, null, null, WAKE); });
                return;
            }
            // 켜지고 Ensemble이 뜰 때까지 기다리며 15초마다 확인한다.
            for (int i = 1; i <= 12; i++) {
                final int n = i;
                runOnUiThread(() -> { if (mine == attempt) showProgress(name + " 켜는 중… 켜기 신호를 보냈습니다. Windows와 Ensemble이 켜질 때까지 기다립니다 (" + (n * 15) + "초)"); });
                try { Thread.sleep(15000); } catch (InterruptedException e) { return; }
                if (mine != attempt) return;
                if (Notify.reach(this) != null) { runOnUiThread(() -> { if (mine == attempt) connect(); }); return; }
            }
            runOnUiThread(() -> { if (mine == attempt) showMessage("PC가 아직 켜지지 않았습니다", "켜기 신호는 보냈지만 3분 안에 연결되지 않았습니다.",
                    new String[]{"PC가 랜선으로 연결돼 있나요?", "PC의 Wake-on-LAN 설정(BIOS·랜카드)이 켜져 있나요?", "Windows 로그인 뒤 앙상블이 저절로 켜지나요?"}, null, WAKE); });
        }).start();
    }

    /** 저장된 주소를 한꺼번에 확인해, 먼저 응답하는 주소로 화면을 연다. */
    private void connect() { connect(false); }

    /** 찾은 길: 주소와, 같은 Wi-Fi·Tailscale 로 붙었으면 그 호스트(NAS 중계면 null). */
    private static final class Route {
        final String base, host;
        Route(String base, String host) { this.base = base; this.host = host; }
    }

    /**
     * 접속할 길을 고른다. 같은 Wi-Fi·Tailscale 주소를 모두 한꺼번에 묻고(먼저 답한 곳으로 간다),
     * 그사이 답이 없으면 NAS 중계에도 함께 묻는다. 예전에는 주소마다 3초씩 차례로 기다려 밖에서는 늦게 떴다.
     * quiet: 화면을 가리지 않고 뒤에서 다시 고른다. 길이 바뀌었을 때만 화면을 새 길로 옮기고, 실패하면 화면은 그대로 둔다.
     */
    private void connect(boolean quiet) {
        final int mine = ++attempt;
        String pc = Store.computer(this);
        if (!quiet) showProgress((pc.isEmpty() ? "PC" : pc) + "를 찾는 중…");
        new Thread(() -> {
            String fp = Store.fingerprint(this), token = Store.token(this);
            int port = Store.port(this);
            java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newCachedThreadPool();
            java.util.concurrent.CompletionService<Route> race = new java.util.concurrent.ExecutorCompletionService<>(pool);
            int running = 0;
            for (String host : Store.hosts(this)) {
                if (host.isEmpty()) continue;
                String candidate = "https://" + host + ":" + port;
                race.submit(() -> {
                    try { Net.post(candidate, "/remote/ping", new JSONObject(), new Net.Pinned(fp), token, 3000); }
                    catch (Net.ServerError e) { throw e; }
                    catch (Exception e) { throw new Exception(host + " · " + e.getMessage()); }
                    return new Route(candidate, host);
                });
                running++;
            }
            boolean relayAsked = false;
            long relayAt = System.currentTimeMillis() + RELAY_HEAD_START;
            Route won = null;
            String why = "";
            try {
                while (won == null) {
                    if (!relayAsked && Store.hasRelay(this) && (running == 0 || System.currentTimeMillis() >= relayAt)) {
                        relayAsked = true;
                        running++;
                        race.submit(() -> viaRelay(fp, token));
                        if (!quiet) runOnUiThread(() -> { if (mine == attempt && loading != null) loading.note("집 밖이라 NAS 중계로 연결하는 중…"); });
                    }
                    if (running == 0) break;
                    long wait = relayAsked || !Store.hasRelay(this) ? 30_000 : Math.max(1, relayAt - System.currentTimeMillis());
                    java.util.concurrent.Future<Route> next = race.poll(wait, java.util.concurrent.TimeUnit.MILLISECONDS);
                    if (next == null) continue;
                    running--;
                    try {
                        won = next.get();
                    } catch (java.util.concurrent.ExecutionException e) {
                        Throwable cause = e.getCause();
                        if (cause instanceof Net.ServerError && ((Net.ServerError) cause).status == 401) { runOnUiThread(() -> { if (mine == attempt) unpaired(); }); return; }
                        why = cause == null ? String.valueOf(e) : String.valueOf(cause.getMessage());
                    }
                }
            } catch (InterruptedException e) {
                return;
            } finally {
                pool.shutdownNow();
            }
            if (won == null) {
                final String reason = why;
                // 조용히 다시 고르던 중이면 화면은 그대로 둔다. 연결 실패 화면이면 조금 뒤 다시 해 본다.
                if (quiet) { runOnUiThread(() -> { if (mine == attempt) retryLater(reason); }); return; }
                runOnUiThread(() -> { if (mine == attempt) showMessage("PC에 연결하지 못했습니다", "길이 끊겨 고양이들이 문서를 들고 기다리고 있어요.",
                        new String[]{"PC에서 앙상블이 켜져 있나요?", "앙상블의 모바일 연결이 켜져 있나요?", "같은 Wi-Fi·Tailscale이거나, PC의 NAS 중계가 켜져 있나요?"}, reason, RETRY); });
                return;
            }
            final Route route = won;
            if (route.host != null) Store.remember(this, route.host);
            if (!quiet) runOnUiThread(() -> { if (mine == attempt && loading != null) { loading.step(0, Ui.DONE); loading.step(1, Ui.ACTIVE); loading.note(""); } });
            choosePatch(route.base, fp, token);
            runOnUiThread(() -> {
                // 조용히 다시 골랐는데 길이 같으면 화면을 그대로 둔다. 연결 실패 화면이 떠 있으면 연다.
                if (mine == attempt && !(quiet && route.base.equals(base) && !stranded)) open(route.base);
                // 새 앱 알림을 눌러 앱을 열었으면 연결된 뒤 바로 받는다.
                if (mine == attempt && pendingAppDownload) { pendingAppDownload = false; downloadUpdate(); }
            });
            // 같은 Wi-Fi로 붙었을 때 NAS 중계 정보를 새로 받아 둔다(밖에서 쓸 기기 전용 키). 화면을 먼저 열고 뒤에서 한다.
            if (route.host != null && !route.host.equals("127.0.0.1")) {
                try { JSONObject relay = Net.post(route.base, "/remote/relay", new JSONObject(), new Net.Pinned(fp), token, 3000); Store.saveRelay(this, relay.has("host") ? relay : null); } catch (Exception ignored) {}
            }
            if (!quiet && mine == attempt) checkPatch(false);
        }).start();
    }

    /**
     * NAS 중계로 PC에 붙어 본다. 인증서 지문 확인은 그대로다.
     * 방금 페어링한 기기는 PC가 중계에 알리기까지 잠깐 걸릴 수 있어 한 번 더 시도한다.
     */
    private Route viaRelay(String fp, String token) throws Exception {
        Exception last = null;
        for (int tries = 0; tries < 2; tries++) {
            if (tries > 0) Thread.sleep(3000);
            try {
                int local = Tunnel.open(this, Store.relayHost(this), Store.relayPort(this), Store.relayPc(this), Store.relayDevice(this), Store.relayKey(this));
                String candidate = "https://127.0.0.1:" + local;
                Net.post(candidate, "/remote/ping", new JSONObject(), new Net.Pinned(fp), token, 8000);
                return new Route(candidate, null);
            } catch (Net.ServerError e) {
                if (e.status == 401) throw e;
                last = e;
            } catch (Exception e) {
                last = e;
            }
        }
        throw new Exception("NAS 중계 · " + (last == null ? "" : last.getMessage()));
    }

    // ---- 화면 패치 ----

    /** PC 화면 정보를 받아 이번 연결에서 받아 둔 화면 패치를 쓸지 고른다. 옛 PC 라 모르면 PC 화면을 쓴다. */
    private void choosePatch(String candidate, String fp, String token) {
        JSONObject hello = null;
        try { hello = Net.post(candidate, "/remote/hello", new JSONObject(), new Net.Pinned(fp), token, 4000); } catch (Exception ignored) {}
        Patch.choose(this, hello);
        // PC 에 새 휴대폰 앱이 있으면 적어 두고 처음이면 알린다(화면은 열릴 때 알림 막대로 보인다).
        if (hello != null) AppUpdate.seenPc(this, hello.optJSONObject("mobileApp"));
    }

    private static volatile boolean patchChecking;
    private static long patchCheckedAt;
    private static boolean shellOffered;

    /**
     * NAS 에서 새 화면 패치를 확인한다(연결할 때 30분에 한 번, 메뉴에서 누르면 바로).
     * 새 패치를 받아 두면 화면에 알려 "지금 적용"을 보이고, 그렇지 않으면 다음에 앱을 열 때 켠다.
     */
    private void checkPatch(boolean manual) {
        if (patchChecking || !Store.hasRelay(this)) {
            if (manual && !Store.hasRelay(this)) say("NAS 중계 정보가 없어 확인할 수 없습니다. 집 Wi-Fi에서 PC에 한 번 연결하면 받아 둡니다.");
            return;
        }
        if (!manual && System.currentTimeMillis() - patchCheckedAt < 30 * 60_000L) return;
        patchChecking = true;
        patchCheckedAt = System.currentTimeMillis();
        new Thread(() -> {
            String result;
            try { result = Patch.check(this); } catch (Exception e) { result = "error"; if (manual) say("화면 업데이트를 확인하지 못했습니다: " + e.getMessage()); }
            finally { patchChecking = false; }
            final String r = result;
            runOnUiThread(() -> {
                notifyPage();
                if (manual && Patch.NONE.equals(r)) say("NAS에 올라간 화면 업데이트가 없습니다.");
                if (manual && Patch.LATEST.equals(r)) say("화면이 이미 최신입니다.");
                if (Patch.NEEDS_SHELL.equals(r)) say("새 화면을 쓰려면 앱을 새 버전으로 한 번 설치해야 합니다. 메뉴 › 새 앱 받기.");
                JSONObject info = Patch.info(this, false);
                if (info.has("shellVersion") && (manual || !shellOffered)) {
                    shellOffered = true;
                    // 새 화면은 위쪽 알림 막대로 알린다. 그걸 모르는 옛 화면(NAS 에서 받은 화면 등)이면 예전처럼 창으로 묻는다.
                    if (web == null) offerDialog(info.optString("shellVersion"));
                    else web.evaluateJavascript("typeof window.ensembleOnApp==='function'", known -> { if (!"true".equals(known)) offerDialog(info.optString("shellVersion")); });
                }
            });
        }).start();
    }

    private void offerDialog(String version) {
        new AlertDialog.Builder(this)
                .setTitle("휴대폰 앱 새 버전 " + version)
                .setMessage("화면은 패치로 바뀌지만, 이번에는 앱 자체가 바뀌었습니다. 다운로드를 누르면 받아서 다운로드 폴더를 엽니다. 거기서 눌러 설치하세요.")
                .setPositiveButton("다운로드", (d, w) -> downloadUpdate())
                .setNegativeButton("나중에", null)
                .show();
    }

    /** 화면에 화면 패치 상태가 바뀌었다고 알린다(화면이 그 기능을 알 때만). */
    private void notifyPage() {
        if (web == null || base == null) return;
        String info = Patch.info(this, patchChecking).toString();
        web.evaluateJavascript("window.ensembleOnPatch&&window.ensembleOnPatch(" + JSONObject.quote(info) + ")", null);
    }

    /** 받아 둔 화면 패치를 지금 켜고 화면을 다시 연다. */
    private void applyPatch() {
        if (!Patch.activateStaged(this)) { say("적용할 화면 업데이트가 없습니다."); return; }
        if (base != null && web != null) { web.reload(); watchTrial(); }
    }

    private final Runnable trialCheck = () -> {
        // 시험 중인 화면이 20초 안에 뜨지 않았다(patchReady 없음). 이전 화면으로 되돌린다.
        if (Patch.onTrial(this) && Patch.rollback(this)) {
            say("새 화면이 제대로 뜨지 않아 이전 화면으로 되돌렸습니다.");
            if (web != null) web.reload();
        }
    };

    private void watchTrial() {
        handler.removeCallbacks(trialCheck);
        if (Patch.servingPatch() && Patch.prefs(this).getBoolean("trial", false)) handler.postDelayed(trialCheck, 20_000);
    }

    /** 새 앱 알림을 눌러 열었으면, 연결된 뒤 새 앱을 받는다. */
    private boolean pendingAppDownload;

    private static boolean wantsAppDownload(Intent intent) {
        return intent != null && intent.getBooleanExtra(AppUpdate.EXTRA_DOWNLOAD, false);
    }

    /**
     * 새 앱 다운로드(알림·화면의 알림 막대·메뉴·연결 실패 화면). 화면은 패치로 바뀌므로 앱 자체가 바뀔 때만 쓴다.
     * 연결된 PC 에 새 앱이 있으면 PC 에서(크기·SHA-256 을 PC 가 알려 준 값과 맞춰 봄), 아니면 NAS 중계의 화면 패치 통로(PPAT)에서 받는다.
     * 받은 APK는 지금 앱과 같은 서명 키로 서명된 더 새 버전인지 확인한 뒤에만 다운로드 폴더에 저장하고, 다운로드 폴더를 연다.
     */
    private void downloadUpdate() {
        if (AppUpdate.downloading) { Toast.makeText(this, "이미 받는 중입니다.", Toast.LENGTH_SHORT).show(); return; }
        if (!Store.paired(this)) { Toast.makeText(this, "PC와 페어링한 뒤 받을 수 있습니다.", Toast.LENGTH_LONG).show(); return; }
        AppUpdate.downloading = true;
        AppUpdate.progress = 0;
        notifyPage();
        Toast.makeText(this, "새 버전을 확인하는 중…", Toast.LENGTH_SHORT).show();
        final String pcBase = base;
        new Thread(() -> {
            try {
                String current = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                File dir = new File(getCacheDir(), "shared");
                if (!dir.exists() && !dir.mkdirs()) throw new Exception("임시 폴더를 만들지 못했습니다.");
                File[] olds = dir.listFiles((d, n) -> n.startsWith("Ensemble") && n.endsWith(".apk"));
                if (olds != null) for (File f : olds) f.delete(); // 받다 만 것·옛 버전은 지우고 처음부터 받는다
                File apk = new File(dir, "Ensemble-update.apk");
                JSONObject best = AppUpdate.best(this);
                String version = null;
                String pcError = null;
                if (best != null && "pc".equals(best.optString("source")) && pcBase != null) {
                    try { version = fetchFromPc(pcBase, apk); }
                    catch (Exception e) { pcError = e.getMessage(); apk.delete(); }
                }
                if (version == null) {
                    // PC 에 없거나 PC 에서 받지 못했다. NAS 중계에서 받는다(PC가 꺼졌거나 구버전 앱이 PC와 맞지 않아도 받게).
                    if (!Store.hasRelay(this)) {
                        say(pcError != null ? "PC에서 새 앱을 받지 못했습니다: " + pcError : "NAS 중계 정보가 없어 받을 수 없습니다. 집 Wi-Fi에서 PC에 한 번 연결하면 중계 정보를 받아 둡니다.");
                        return;
                    }
                    // "받는 중"은 NAS에 더 새 버전이 있다는 걸 확인한 뒤에만 띄운다(최신이면 바로 "이미 최신").
                    final String[] found = {""};
                    version = Patch.fetchShell(this, apk, v -> { found[0] = v; say("새 버전 " + v + "을 NAS에서 받는 중…"); }, percent -> downloadProgress(found[0], percent));
                    if (version == null) { say(pcError != null ? "PC에서 새 앱을 받지 못했습니다: " + pcError : "이미 최신 버전입니다(" + current + ")."); return; }
                }
                // 받은 파일 이름에는 버전을 넣지 않는다(버전은 앱 정보·앱 설정에 보인다).
                File named = new File(dir, "Ensemble.apk");
                if (!apk.renameTo(named)) named = apk;
                store(named);
            } catch (Exception e) {
                say("새 버전을 받지 못했습니다: " + e.getMessage());
            } finally {
                AppUpdate.downloading = false;
                AppUpdate.failed(this);
                runOnUiThread(this::notifyPage);
            }
        }).start();
    }

    /** 연결된 PC 에서 새 앱을 받는다. PC 가 알려 준 크기·SHA-256 과 맞아야 한다. 받은 버전을 돌려준다. */
    private String fetchFromPc(String pcBase, File out) throws Exception {
        SharedPreferences p = AppUpdate.prefs(this);
        long size = p.getLong("pcSize", 0);
        String sha = p.getString("pcSha", ""), version = p.getString("pcVersion", "");
        if (size <= 0 || !sha.matches("[0-9a-f]{64}") || !AppUpdate.validVersion(version)) throw new Exception("PC가 알려 준 새 앱 정보가 이상합니다.");
        say("새 버전 " + version + "을 PC에서 받는 중…");
        HttpsURLConnection c = Net.open(pcBase + "/remote/app.apk", new Net.Pinned(Store.fingerprint(this)), 8000);
        try {
            c.setRequestProperty("Authorization", "Bearer " + Store.token(this));
            int status = c.getResponseCode();
            if (status != 200) throw new Exception("HTTP " + status);
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            long total = 0;
            int shown = -1;
            try (InputStream in = c.getInputStream(); FileOutputStream f = new FileOutputStream(out)) {
                byte[] buf = new byte[65536];
                for (int read; (read = in.read(buf)) > 0; ) {
                    total += read;
                    if (total > size) throw new Exception("PC가 알려 준 것보다 큰 파일이 왔습니다.");
                    f.write(buf, 0, read);
                    digest.update(buf, 0, read);
                    int percent = (int) (total * 100 / size);
                    if (percent != shown) { shown = percent; downloadProgress(version, percent); }
                }
            }
            if (total != size || !PatchFormat.hex(digest.digest()).equals(sha)) throw new Exception("받은 파일이 깨졌습니다(해시 불일치).");
            return version;
        } catch (Exception e) {
            out.delete();
            throw e;
        } finally { c.disconnect(); }
    }

    private long progressShownAt;

    /** 받는 동안: 알림 줄의 진행률과 화면(알림 막대·메뉴). 화면은 너무 자주 고치지 않는다. */
    private void downloadProgress(String version, int percent) {
        AppUpdate.progress(this, version, percent);
        long now = System.currentTimeMillis();
        if (percent >= 100 || now - progressShownAt > 400) { progressShownAt = now; runOnUiThread(this::notifyPage); }
    }

    private void say(String text) { runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_LONG).show()); }

    /** 받은 APK가 이 앱과 같은 패키지·같은 서명 키인지. 서명을 읽지 못하면 null(판단 불가). */
    private Boolean sameSigner(File apk) {
        try {
            android.content.pm.PackageManager pm = getPackageManager();
            int flags = android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES;
            android.content.pm.PackageInfo theirs = pm.getPackageArchiveInfo(apk.getPath(), flags);
            if (theirs == null) return false;
            if (!getPackageName().equals(theirs.packageName)) return false;
            // 실제로 더 새 버전이어야 한다(같은 키로 서명된 옛 APK에 새 버전 이름을 붙인 것을 걸러 냄).
            if (theirs.getLongVersionCode() <= getPackageManager().getPackageInfo(getPackageName(), 0).getLongVersionCode()) return false;
            android.content.pm.PackageInfo mine = pm.getPackageInfo(getPackageName(), flags);
            if (theirs.signingInfo == null || mine.signingInfo == null) return null;
            android.content.pm.Signature[] a = mine.signingInfo.getApkContentsSigners(), b = theirs.signingInfo.getApkContentsSigners();
            if (a == null || b == null || a.length != b.length) return false;
            java.util.Set<String> set = new java.util.HashSet<>();
            for (android.content.pm.Signature s : a) set.add(s.toCharsString());
            for (android.content.pm.Signature s : b) if (!set.contains(s.toCharsString())) return false;
            return true;
        } catch (Exception e) { return null; }
    }

    /** 서명 키를 확인하고 다운로드 폴더에 저장한다. 같은 서명 키임을 확인하지 못하면 저장하지 않는다. */
    private void store(File apk) {
        Boolean same = sameSigner(apk);
        if (!Boolean.TRUE.equals(same)) { apk.delete(); say("받은 파일이 이 앱의 새 버전이 아니어서(서명·버전 확인 실패) 저장하지 않았습니다."); return; }
        try {
            removeOldDownloads();
            android.content.ContentValues values = new android.content.ContentValues();
            values.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, apk.getName());
            values.put(android.provider.MediaStore.Downloads.MIME_TYPE, "application/vnd.android.package-archive");
            Uri saved = getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (saved == null) throw new Exception("다운로드 폴더에 저장하지 못했습니다.");
            try (InputStream in = new java.io.FileInputStream(apk); java.io.OutputStream out = getContentResolver().openOutputStream(saved)) {
                byte[] buf = new byte[65536];
                int read;
                while ((read = in.read(buf)) > 0) out.write(buf, 0, read);
            }
            String name = savedName(saved, apk.getName());
            int code = savedCode(apk);
            apk.delete();
            AppUpdate.done(this, name, code);
            runOnUiThread(() -> openDownloads(name));
        } catch (Exception e) {
            say("새 버전을 저장하지 못했습니다: " + e.getMessage());
        }
    }

    /** 받은 APK 의 versionCode(메뉴에 "받아 둠"을 보이려고 적어 둔다). */
    private int savedCode(File apk) {
        try {
            android.content.pm.PackageInfo info = getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
            return info == null ? 0 : (int) info.getLongVersionCode();
        } catch (Exception e) { return 0; }
    }

    /**
     * 받은 새 앱을 설치할 수 있게 안드로이드의 다운로드 폴더(파일 앱)를 연다.
     * 앱을 보고 있지 않으면 열지 않는다(안드로이드가 막는다). 그때는 "새 앱을 받았습니다" 알림을 누르면 열린다.
     */
    private void openDownloads(String name) {
        if (!Notify.foreground) return;
        boolean opened = false;
        try { startActivity(AppUpdate.downloadsIntent()); opened = true; } catch (Exception ignored) {}
        if (!opened) {
            // 다운로드 화면이 없는 휴대폰: 파일 앱의 Download 폴더를 연다.
            Intent folder = new Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse("content://com.android.externalstorage.documents/document/primary%3ADownload"), "vnd.android.document/directory");
            try { startActivity(folder); opened = true; } catch (Exception ignored) {}
        }
        Toast.makeText(this, opened ? "다운로드 폴더를 열었습니다. '" + name + "'을 눌러 설치하세요." : "내 파일 › 다운로드의 '" + name + "'을 눌러 설치하세요.", Toast.LENGTH_LONG).show();
    }

    /**
     * 전에 이 앱이 다운로드 폴더에 저장한 Ensemble*.apk 를 지운다. 그래야 새 파일이 "Ensemble (1).apk" 가 아니라 Ensemble.apk 로 저장된다.
     * 안드로이드 10+ 에서 이 앱은 자기가 만든 항목만 보고 지울 수 있다(다른 앱이 받은 파일은 건드리지 않는다).
     */
    private void removeOldDownloads() {
        Uri downloads = android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI;
        try (android.database.Cursor c = getContentResolver().query(downloads, new String[]{android.provider.MediaStore.Downloads._ID},
                android.provider.MediaStore.Downloads.DISPLAY_NAME + " LIKE ?", new String[]{"Ensemble%.apk"}, null)) {
            while (c != null && c.moveToNext()) {
                try { getContentResolver().delete(android.content.ContentUris.withAppendedId(downloads, c.getLong(0)), null, null); } catch (Exception ignored) {}
            }
        } catch (Exception ignored) {}
    }

    /** 다운로드 폴더에 실제로 붙은 이름(같은 이름이 있으면 안드로이드가 번호를 붙인다). */
    private String savedName(Uri saved, String fallback) {
        try (android.database.Cursor c = getContentResolver().query(saved, new String[]{android.provider.MediaStore.Downloads.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (Exception ignored) {}
        return fallback;
    }

    /** 로딩 화면을 보인다(이미 보이고 있으면 아래 글만 바꾼다). */
    private void showProgress(String text) {
        stranded = false;
        handler.removeCallbacks(retryTick);
        if (loading != null && loading.view.getParent() == root && root.getChildCount() == 1) {
            loading.note(text);
            return;
        }
        root.removeAllViews();
        loading = new Ui.Loading(this);
        loading.note(text);
        root.addView(loading.view, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
    }

    /** 웹 화면이 처음 그려지면 로딩 화면을 걷는다. */
    private void revealPage() {
        if (loading == null || root == null || loading.view.getParent() != root) return;
        loading.dismiss();
        loading = null;
    }

    /**
     * 휴대폰을 밝은·어두운 모드로 바꾸면 바탕색을 맞춘다(화면을 다시 만들지 않는다).
     * 폴드를 펴고 접을 때(작은 쪽 너비·화소 밀도가 바뀜)도 화면을 다시 만들지 않고 여기로 온다. 앱을 처음부터 다시 띄우면
     * 로딩 화면이 끼고 휴대폰 화면을 다시 읽었다. 폰 화면 ↔ 패드 화면 배치는 휴대폰 화면(app.js)이 너비를 보고 스스로 바꾼다.
     */
    @Override public void onConfigurationChanged(@androidx.annotation.NonNull android.content.res.Configuration config) {
        super.onConfigurationChanged(config);
        recolor();
        // 안내 화면이 떠 있으면 가운데 칸 너비를 새 화면 너비에 맞춘다 (처음 잰 픽셀 너비로 남으면 접은 화면에서 양옆이 잘린다).
        if (messageCol != null && messageCol.isAttachedToWindow()) {
            android.view.ViewGroup.LayoutParams lp = messageCol.getLayoutParams();
            lp.width = messageColWidth(config.screenWidthDp);
            messageCol.setLayoutParams(lp);
        }
    }

    /** 밝기·색 테마가 바뀌었으면 앱 바탕·상태 표시줄을 맞춘다(휴대폰 화면은 스스로 바꾼다). */
    private void recolor() {
        Ui.init(this);
        if (root != null) root.setBackgroundColor(Ui.BG);
        if (web != null) web.setBackgroundColor(Ui.BG);
    }

    private static String sessionOf(Intent intent) {
        String id = intent == null ? null : intent.getStringExtra("session");
        return id != null && id.matches("[A-Za-z0-9_-]{1,80}") ? id : null;
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (wantsAppDownload(intent)) {
            if (base != null) downloadUpdate(); else pendingAppDownload = true;
            return;
        }
        String id = sessionOf(intent);
        if (id == null) return;
        if (base != null && web != null && web.getUrl() != null && web.getUrl().startsWith(base + "/m/")) web.evaluateJavascript("location.hash='#/s/" + id + "'", null);
        else pendingSession = id;
    }

    /** 앱이 뒤로 간 시각. 오래 뒤에 있다 돌아오면 끊김을 기다리지 않고 조용히 길을 다시 잡는다. */
    private long pausedAt;
    @Override protected void onResume() {
        super.onResume(); Notify.foreground = true;
        // 절전·통신망 전환 동안 연결이 죽었을 수 있다. 화면은 그대로 두고 뒤에서 길만 다시 확인한다(길이 같으면 화면을 바꾸지 않음).
        if (base != null && pausedAt > 0 && System.currentTimeMillis() - pausedAt > 15000) { handler.removeCallbacks(quietReconnect); handler.postDelayed(quietReconnect, 300); }
        // 연결 실패 화면으로 돌아오면 기다리지 않고 바로 다시 연결해 본다.
        if (stranded && pausedAt > 0) { retryWait = 0; handler.removeCallbacks(retryTick); handler.post(retryTick); }
        pausedAt = 0;
    }
    @Override protected void onPause() { Notify.foreground = false; pausedAt = System.currentTimeMillis(); handler.removeCallbacks(retryTick); super.onPause(); }

    private void ensureWeb() {
        if (web == null && !isFinishing()) web = createWebView();
    }

    private void open(String url) {
        ensureWeb();
        stranded = false;
        retryRound = 0;
        handler.removeCallbacks(retryTick);
        base = url;
        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setCookie(url, "ens=" + Store.token(this) + "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000");
        cookies.flush();
        root.removeAllViews();
        root.addView(web, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        // 로딩 화면은 웹 화면이 처음 그려질 때까지 위에 둔다. 웹 화면의 로딩 화면이 같은 모양으로 이어받는다.
        if (loading != null) {
            loading.step(0, Ui.DONE);
            loading.step(1, Ui.ACTIVE);
            loading.note("");
            root.addView(loading.view, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
            final Ui.Loading shown = loading;
            handler.postDelayed(() -> { if (loading == shown) revealPage(); }, 15000);
        }
        String current = web.getUrl();
        if (current == null || !current.startsWith(url + "/")) web.loadUrl(url + "/m/" + (pendingSession == null ? "" : "#/s/" + pendingSession)); else if (pendingSession != null) web.evaluateJavascript("location.hash='#/s/" + pendingSession + "'", null); else web.reload();
        pendingSession = null;
        watchTrial();
    }

    private void unpaired() {
        Tunnel.close();
        // PC 가 이 기기를 지웠다. 원격 디버깅도 내린다 (켜 두어도 401 로 멈출 뿐이다).
        RemoteAdbService.setEnabled(this, false);
        showMessage("연결이 해제됐습니다", "PC의 앙상블에서 이 기기 연결을 끊었습니다. 다시 쓰려면 새로 페어링하세요.", null, null, UNPAIRED);
    }

    /** 화면을 떠나면 로컬 중계 터널을 닫는다. 다시 돌아오면 connect()가 새로 연다. */
    @Override protected void onDestroy() {
        ++attempt;
        handler.removeCallbacks(quietReconnect);
        handler.removeCallbacks(trialCheck);
        handler.removeCallbacks(retryTick);
        if (networkCallback != null) { try { getSystemService(android.net.ConnectivityManager.class).unregisterNetworkCallback(networkCallback); } catch (Exception ignored) {} }
        Tunnel.close();
        super.onDestroy();
    }

    private void repair() {
        Tunnel.close();
        RemoteAdbService.setEnabled(this, false);
        Store.clear(this);
        CookieManager.getInstance().removeAllCookies(null);
        startActivity(new Intent(this, PairActivity.class));
        finish();
    }

    private void settings() {
        String pc = Store.computer(this);
        new AlertDialog.Builder(this)
                .setTitle("연결 설정")
                .setMessage("PC: " + (pc.isEmpty() ? "-" : pc) + "\n주소: " + String.join(", ", Store.hosts(this)) + "\n포트: " + Store.port(this) + "\n인증서: " + Store.fingerprint(this).substring(0, 16) + "…")
                .setPositiveButton("다시 연결", (d, w) -> connect())
                .setNeutralButton("다른 PC와 페어링", (d, w) -> repair())
                .setNegativeButton("닫기", null)
                .show();
    }

    /** PC에서 받아 다른 앱으로 열 수 있는 파일 주소: 첨부·보고·대화 속 파일·질문 그림. */
    private static final String[] FILE_ROUTES = {"/remote/file?", "/remote/report-file?", "/remote/entry-file?", "/remote/question-image?"};

    /** 첨부 파일을 PC에서 받아 휴대폰의 다른 앱으로 연다. 페어링한 PC 주소의 파일만 받는다. */
    private void download(String url, String name) {
        if (base == null || url == null) return;
        boolean allowed = false;
        for (String route : FILE_ROUTES) allowed |= url.startsWith(base + route);
        if (!allowed) return;
        Toast.makeText(this, name + " 받는 중…", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            try {
                HttpsURLConnection c = Net.open(url, new Net.Pinned(Store.fingerprint(this)), 5000);
                c.setRequestProperty("Authorization", "Bearer " + Store.token(this));
                if (c.getResponseCode() != 200) {
                    int status = c.getResponseCode();
                    c.disconnect();
                    throw new Exception("HTTP " + status);
                }
                File dir = new File(getCacheDir(), "shared");
                dir.mkdirs();
                File out = new File(dir, name.replaceAll("[\\\\/:*?\"<>|]", "_"));
                try (InputStream in = c.getInputStream(); FileOutputStream f = new FileOutputStream(out)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) f.write(buf, 0, n);
                } finally { c.disconnect(); }
                Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", out);
                String ext = MimeTypeMap.getFileExtensionFromUrl(Uri.encode(out.getName()));
                String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext == null ? "" : ext.toLowerCase());
                Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime == null ? "*/*" : mime).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> {
                    try { startActivity(Intent.createChooser(view, name)); }
                    catch (ActivityNotFoundException e) { Toast.makeText(this, "이 파일을 열 수 있는 앱이 없습니다.", Toast.LENGTH_LONG).show(); }
                });
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, "파일을 받지 못했습니다: " + e.getMessage(), Toast.LENGTH_LONG).show());
            }
        }).start();
    }

    /** 다운로드 폴더에 붙일 이름: 경로·제어 문자를 바꾸고, 앞뒤의 점·공백을 깎고, 너무 길면 확장자를 남기고 줄인다. */
    private static String safeFileName(String name) {
        String safe = (name == null ? "" : name).replaceAll("[\\p{Cntrl}\\\\/:*?\"<>|]", "_").replaceAll("^[.\\s]+|[.\\s]+$", "");
        if (safe.isEmpty()) safe = "파일";
        if (safe.length() > 120) {
            int dot = safe.lastIndexOf('.');
            String ext = dot > 0 && safe.length() - dot <= 10 ? safe.substring(dot) : "";
            safe = safe.substring(0, 120 - ext.length()) + ext;
        }
        return safe;
    }

    /** 다운로드 폴더에 받는 중인 주소 (같은 단추를 연달아 눌러 "이름 (1)" 이 생기지 않게). */
    private final java.util.Set<String> saving = java.util.Collections.synchronizedSet(new java.util.HashSet<>());

    /**
     * AI 가 답·보고에 올린 PC 파일을 휴대폰의 다운로드 폴더에 저장한다 (내 파일 › 다운로드).
     * 같은 이름이 있으면 안드로이드가 "이름 (1)" 처럼 번호를 붙인다. 받다가 실패하면 반쯤 쓴 항목을 지운다.
     */
    private void saveToDownloads(String url, String name) {
        if (base == null || url == null) return;
        boolean allowed = false;
        for (String route : FILE_ROUTES) allowed |= url.startsWith(base + route);
        if (!allowed) return;
        String safe = safeFileName(name);
        if (!saving.add(url)) {
            Toast.makeText(this, safe + " 은(는) 이미 다운로드하는 중입니다.", Toast.LENGTH_SHORT).show();
            return;
        }
        Toast.makeText(this, safe + " 다운로드 중…", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            Uri saved = null;
            HttpsURLConnection c = null;
            try {
                c = Net.open(url, new Net.Pinned(Store.fingerprint(this)), 5000);
                c.setRequestProperty("Authorization", "Bearer " + Store.token(this));
                if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
                String ext = MimeTypeMap.getFileExtensionFromUrl(Uri.encode(safe));
                String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext == null ? "" : ext.toLowerCase());
                android.content.ContentValues values = new android.content.ContentValues();
                values.put(android.provider.MediaStore.Downloads.DISPLAY_NAME, safe);
                values.put(android.provider.MediaStore.Downloads.MIME_TYPE, mime == null ? "application/octet-stream" : mime);
                values.put(android.provider.MediaStore.Downloads.IS_PENDING, 1);
                saved = getContentResolver().insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (saved == null) throw new Exception("다운로드 폴더에 저장하지 못했습니다.");
                try (InputStream in = c.getInputStream(); java.io.OutputStream out = getContentResolver().openOutputStream(saved)) {
                    if (out == null) throw new Exception("다운로드 폴더에 쓰지 못했습니다.");
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                android.content.ContentValues done = new android.content.ContentValues();
                done.put(android.provider.MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(saved, done, null, null);
                String finalName = savedName(saved, safe);
                runOnUiThread(() -> Toast.makeText(this, "다운로드 폴더에 저장했습니다: " + finalName, Toast.LENGTH_LONG).show());
            } catch (Exception e) {
                if (saved != null) {
                    try { getContentResolver().delete(saved, null, null); } catch (Exception ignored) {}
                }
                runOnUiThread(() -> Toast.makeText(this, "다운로드하지 못했습니다: " + e.getMessage(), Toast.LENGTH_LONG).show());
            } finally {
                if (c != null) c.disconnect();
                saving.remove(url);
            }
        }).start();
    }

    /** 설치하려고 받는 중인 주소 (연달아 눌러도 한 번만 받게). */
    private final java.util.Set<String> installing = java.util.Collections.synchronizedSet(new java.util.HashSet<>());

    /**
     * AI 가 답·보고에 올린 APK 를 PC 에서 받아 안드로이드 설치 화면을 띄운다. 마지막 "설치"는 사람이 누른다 (안드로이드 규칙).
     * - 앙상블이 앱을 설치하도록 허용되지 않았으면 그 설정 화면을 연다.
     * - 같은 앱이 다른 서명으로 깔려 있거나 더 새 판이 깔려 있으면 설치 화면 대신 까닭과 "앱 정보" (지우기) 를 보여 준다
     *   (안드로이드는 그때 "앱이 설치되지 않음" 만 띄워 까닭을 알 수 없다).
     */
    private void installFromPc(String url, String name) {
        if (base == null || url == null) return;
        boolean allowed = false;
        for (String route : FILE_ROUTES) allowed |= url.startsWith(base + route);
        if (!allowed) return;
        String safe = safeFileName(name);
        if (!safe.toLowerCase(java.util.Locale.ROOT).endsWith(".apk")) {
            Toast.makeText(this, "APK 파일만 설치할 수 있습니다.", Toast.LENGTH_LONG).show();
            return;
        }
        if (!getPackageManager().canRequestPackageInstalls()) {
            Toast.makeText(this, "앙상블이 앱을 설치하도록 허용한 뒤 다시 \"설치\"를 누르세요.", Toast.LENGTH_LONG).show();
            try {
                startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
            } catch (ActivityNotFoundException ignored) {}
            return;
        }
        if (!installing.add(url)) {
            Toast.makeText(this, safe + " 은(는) 이미 받는 중입니다.", Toast.LENGTH_SHORT).show();
            return;
        }
        Toast.makeText(this, safe + " 받는 중…", Toast.LENGTH_SHORT).show();
        new Thread(() -> {
            HttpsURLConnection c = null;
            try {
                // 요청마다 따로 받는다 (다른 APK 를 받는 중일 때 그 파일을 지우지 않게). 전에 받은 것은 아무것도 받지 않을 때 지운다.
                File root = new File(getCacheDir(), "shared/install");
                synchronized (installing) {
                    if (installing.size() == 1) deleteTree(root);
                }
                File dir = new File(root, Long.toString(System.nanoTime()));
                if (!dir.mkdirs()) throw new Exception("임시 폴더를 만들지 못했습니다.");
                File apk = new File(dir, safe);
                c = Net.open(url, new Net.Pinned(Store.fingerprint(this)), 5000);
                c.setRequestProperty("Authorization", "Bearer " + Store.token(this));
                if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
                try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(apk)) {
                    byte[] buf = new byte[65536];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                android.content.pm.PackageManager pm = getPackageManager();
                // 안드로이드 10 의 아카이브 읽기는 GET_SIGNATURES 가 있어야 서명을 모은다 (없으면 signingInfo 가 비어 서명 검사가 빠진다).
                @SuppressWarnings("deprecation")
                int flags = android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES | android.content.pm.PackageManager.GET_SIGNATURES;
                android.content.pm.PackageInfo theirs = pm.getPackageArchiveInfo(apk.getPath(), flags);
                if (theirs == null) throw new Exception("설치 파일이 아니거나 깨졌습니다.");
                String conflict = installConflict(theirs);
                if (conflict != null) {
                    String target = theirs.packageName;
                    boolean installed = isInstalled(target);
                    runOnUiThread(() -> {
                        if (isFinishing() || isDestroyed()) return;
                        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle("설치할 수 없습니다").setMessage(conflict).setNegativeButton("닫기", null);
                        if (installed) {
                            dialog.setPositiveButton("앱 정보 열기", (d, w) -> {
                                try {
                                    startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + target)));
                                } catch (ActivityNotFoundException ignored) {}
                            });
                        }
                        dialog.show();
                    });
                    return;
                }
                Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", apk);
                Intent install = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> {
                    try { startActivity(install); }
                    catch (ActivityNotFoundException e) { Toast.makeText(this, "설치 화면을 열 수 없습니다.", Toast.LENGTH_LONG).show(); }
                });
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(this, "설치 파일을 받지 못했습니다: " + e.getMessage(), Toast.LENGTH_LONG).show());
            } finally {
                if (c != null) c.disconnect();
                installing.remove(url);
            }
        }).start();
    }

    private static void deleteTree(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) deleteTree(child);
        file.delete();
    }

    private boolean isInstalled(String packageName) {
        try {
            getPackageManager().getPackageInfo(packageName, 0);
            return true;
        } catch (android.content.pm.PackageManager.NameNotFoundException e) {
            return false;
        }
    }

    /** 설치하면 실패할 까닭 (시험 전용 빌드, 이미 깔린 같은 앱의 다른 서명·더 새 판). 없으면 null. */
    private String installConflict(android.content.pm.PackageInfo theirs) {
        if (theirs.applicationInfo != null && (theirs.applicationInfo.flags & ApplicationInfo.FLAG_TEST_ONLY) != 0) {
            return "시험 전용 빌드(testOnly)라 휴대폰에서 설치할 수 없습니다.\nAndroid Studio 실행 단추 대신 gradle assembleDebug/assembleRelease 로 다시 만드세요.";
        }
        android.content.pm.PackageManager pm = getPackageManager();
        android.content.pm.PackageInfo mine;
        try {
            mine = pm.getPackageInfo(theirs.packageName, android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES);
        } catch (android.content.pm.PackageManager.NameNotFoundException notInstalled) {
            return null;
        }
        String label = mine.applicationInfo != null ? String.valueOf(pm.getApplicationLabel(mine.applicationInfo)) : theirs.packageName;
        if (theirs.signingInfo != null && mine.signingInfo != null) {
            android.content.pm.Signature[] a = mine.signingInfo.getApkContentsSigners(), b = theirs.signingInfo.getApkContentsSigners();
            java.util.Set<String> installed = new java.util.HashSet<>();
            if (a != null) for (android.content.pm.Signature s : a) installed.add(s.toCharsString());
            boolean same = a != null && b != null && a.length == b.length;
            if (same) for (android.content.pm.Signature s : b) same &= installed.contains(s.toCharsString());
            // 서명 키를 바꾼 앱(v3 계보): 깔린 서명자가 새 APK 의 서명 내력에 있으면 정상 업데이트다.
            if (!same && a != null && a.length == 1 && theirs.signingInfo.hasPastSigningCertificates()) {
                for (android.content.pm.Signature past : theirs.signingInfo.getSigningCertificateHistory()) {
                    if (past.toCharsString().equals(a[0].toCharsString())) same = true;
                }
            }
            if (!same) {
                return "'" + label + "' 이(가) 다른 서명으로 이미 깔려 있어 덮어 설치할 수 없습니다.\n"
                        + "앱 정보에서 먼저 지운 뒤 다시 \"설치\"를 누르세요. (지우면 그 앱에 저장된 내용도 지워집니다.)";
            }
        }
        if (theirs.getLongVersionCode() < mine.getLongVersionCode()) {
            return "'" + label + "' 은(는) 더 새 판(" + mine.versionName + ")이 깔려 있어 이 판(" + theirs.versionName + ")으로 설치할 수 없습니다.\n"
                    + "옛 판으로 바꾸려면 앱 정보에서 먼저 지우세요.";
        }
        return null;
    }

    /** 웹 화면(PC가 내려준 Ensemble 모바일 화면)이 부르는 기능. */
    private final class Bridge {
        /** 이 휴대폰 앱 버전(설정 화면 아래에 PC 버전과 함께 보여 준다). */
        /** 메뉴 › 테마: {"mode":"system|light|dark","palette":"paper|aurora|…"}. 주소(같은 Wi-Fi·중계)가 달라도 같은 테마를 쓰게 앱에 둔다. */
        @JavascriptInterface public String uiTheme() {
            try { return new JSONObject().put("mode", Ui.themeMode(MainActivity.this)).put("palette", Ui.themePalette(MainActivity.this)).toString(); } catch (Exception e) { return "{}"; }
        }
        @JavascriptInterface public void setUiTheme(String json) {
            try {
                JSONObject o = new JSONObject(json);
                Ui.saveTheme(MainActivity.this, o.optString("mode", "system"), o.optString("palette", "paper"));
            } catch (Exception ignored) { return; }
            runOnUiThread(MainActivity.this::recolor);
        }
        @JavascriptInterface public String appVersion() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
        }
        /** 메뉴 › 새 버전 다운로드(받기만 하고 설치는 사용자가 직접). */
        @JavascriptInterface public void downloadUpdate() { runOnUiThread(MainActivity.this::downloadUpdate); }
        /** 받아 둔 새 앱을 설치하러 다운로드 폴더를 연다. */
        @JavascriptInterface public void openDownloads() { runOnUiThread(() -> MainActivity.this.openDownloads("Ensemble.apk")); }
        @JavascriptInterface public void settings() { runOnUiThread(MainActivity.this::settings); }
        @JavascriptInterface public void repair() { runOnUiThread(MainActivity.this::repair); }
        @JavascriptInterface public void unpaired() { runOnUiThread(MainActivity.this::unpaired); }
        /** 화면이 연달아 PC에 닿지 못하면 부른다. 뒤에서 길을 다시 고른다. */
        @JavascriptInterface public void reconnect() { runOnUiThread(() -> {
            if (web != null && web.getParent() == root) connect(true);
        }); }
        @JavascriptInterface public void wakePc() { runOnUiThread(() -> {
            if (web == null || web.getParent() != root || isFinishing()) return;
            new AlertDialog.Builder(MainActivity.this).setTitle("PC 켜기")
                .setMessage(Store.computer(MainActivity.this) + "에 NAS를 통해 켜기 신호를 보낼까요?")
                .setNegativeButton("취소", null)
                .setPositiveButton("켜기", (dialog, which) -> {
                    if (web != null && web.getParent() == root) wake();
                }).show();
        }); }
        @JavascriptInterface public void openFile(String url, String name) { runOnUiThread(() -> download(url, name)); }
        /** AI 가 올린 파일을 휴대폰의 다운로드 폴더에 저장한다. */
        @JavascriptInterface public void saveFile(String url, String name) { runOnUiThread(() -> saveToDownloads(url, name)); }
        /** AI 가 올린 APK 를 받아 설치 화면을 띄운다. */
        @JavascriptInterface public void installFile(String url, String name) { runOnUiThread(() -> installFromPc(url, name)); }
        /** 작업 알림 설정: 방식(off|app|periodic)·알림 허용·확인 간격·알릴 일·조용한 시간·마지막 확인. */
        @JavascriptInterface public String notifyState() { return Notify.state(MainActivity.this).toString(); }
        /** 작업 알림의 더 고르는 설정(있는 값만 바꾼다): {"interval":30,"done":true,"ask":true,"error":false,"quiet":true,"quietFrom":23,"quietTo":7}. */
        @JavascriptInterface public void setNotifyOptions(String json) {
            runOnUiThread(() -> { try { Notify.setOptions(MainActivity.this, new JSONObject(json)); } catch (Exception ignored) {} });
        }
        /** 시험 알림을 한 번 띄운다. 알림이 막혀 있으면 false(권한을 묻거나 설정을 열게 한다). */
        @JavascriptInterface public boolean testNotify() {
            if (Notify.test(MainActivity.this)) return true;
            runOnUiThread(() -> {
                if (android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 47);
            });
            return false;
        }
        @JavascriptInterface public void setNotifyMode(String mode) {
            runOnUiThread(() -> {
                Notify.setMode(MainActivity.this, mode);
                if (!Notify.OFF.equals(Notify.mode(MainActivity.this)) && android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 47);
            });
        }
        /** 화면 패치 상태(메뉴 › 휴대폰 앱): 지금 쓰는 화면, 받아 둔 화면, 마지막 확인, 새 앱. */
        @JavascriptInterface public String patchInfo() { return Patch.info(MainActivity.this, patchChecking).toString(); }
        /** 메뉴 › 화면 업데이트 확인. 결과는 window.ensembleOnPatch 로 알린다. */
        @JavascriptInterface public void checkPatch() { runOnUiThread(() -> MainActivity.this.checkPatch(true)); }
        /** 받아 둔 화면 패치를 지금 켠다(화면을 다시 연다). */
        @JavascriptInterface public void applyPatch() { runOnUiThread(MainActivity.this::applyPatch); }
        /** 화면이 다 떴다. 시험 중이던 화면 패치를 굳힌다(부르지 않으면 20초 뒤 이전 화면으로 되돌림). */
        @JavascriptInterface public void patchReady() { Patch.confirm(MainActivity.this); runOnUiThread(() -> { if (!Patch.onTrial(MainActivity.this)) handler.removeCallbacks(trialCheck); }); }
        /** 원격 디버깅(ADB 터널)을 켜고 끈다. 켜면 포그라운드 서비스가 PC 와 대기 연결을 붙잡는다(알림이 보여야 하므로 알림 허용을 묻는다). */
        @JavascriptInterface public void setRemoteAdb(boolean on) {
            runOnUiThread(() -> {
                RemoteAdbService.setEnabled(MainActivity.this, on);
                if (on && android.os.Build.VERSION.SDK_INT >= 33 && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED)
                    requestPermissions(new String[]{android.Manifest.permission.POST_NOTIFICATIONS}, 47);
            });
        }
        /** 원격 디버깅 상태: {"on":true,"state":"waiting","detail":""}. state: off·connecting·waiting·active·pc-off·adb-off·error. */
        @JavascriptInterface public String remoteAdbState() { return RemoteAdbService.state(MainActivity.this).toString(); }
        /** Android 알림 설정 화면(알림을 꺼 둔 경우). */
        @JavascriptInterface public void openNotifySettings() {
            runOnUiThread(() -> startActivity(new Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, getPackageName())));
        }
    }
}
