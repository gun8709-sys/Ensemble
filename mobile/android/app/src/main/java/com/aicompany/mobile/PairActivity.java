package com.aicompany.mobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.activity.result.ActivityResultLauncher;
import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import com.journeyapps.barcodescanner.ScanContract;
import com.journeyapps.barcodescanner.ScanOptions;
import org.json.JSONObject;

/** PC 화면의 QR(또는 주소와 6자리 코드)로 이 휴대폰을 PC의 Ensemble에 등록한다. */
public class PairActivity extends AppCompatActivity {
    private EditText address, code;
    private TextView status;
    private final ActivityResultLauncher<ScanOptions> scan = registerForActivityResult(new ScanContract(), result -> {
        if (result.getContents() != null) fromQr(result.getContents());
    });

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Ui.init(this);
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(Ui.BG);
        scroll.setFillViewport(true);
        LinearLayout col = Ui.column(this);
        col.addView(Ui.text(this, "Ensemble 연결", 26, Ui.TEXT));
        col.addView(Ui.text(this, "PC의 Ensemble에서 설정 → 모바일 연결 → '페어링 QR 만들기'를 누른 뒤 QR을 스캔하세요.\n같은 Wi-Fi이거나, PC와 휴대폰 모두 Tailscale에 연결돼 있어야 합니다.", 14, Ui.MUTED));
        col.addView(Ui.button(this, "QR 스캔", true, v -> {
            ScanOptions o = new ScanOptions();
            o.setDesiredBarcodeFormats(ScanOptions.QR_CODE);
            o.setPrompt("PC 화면의 페어링 QR을 비추세요");
            o.setBeepEnabled(false);
            o.setOrientationLocked(false);
            scan.launch(o);
        }));
        col.addView(Ui.text(this, "\n또는 직접 입력", 13, Ui.MUTED));
        address = field("PC 주소 (예: 192.168.0.10 또는 100.x.x.x)", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        code = field("6자리 코드", InputType.TYPE_CLASS_NUMBER);
        col.addView(address);
        col.addView(code);
        col.addView(Ui.button(this, "직접 입력으로 연결", false, v -> manual()));
        status = Ui.text(this, "", 14, Ui.ACCENT);
        col.addView(status);
        scroll.addView(col);
        Ui.fitSystemBars(scroll);
        setContentView(scroll);
    }

    private EditText field(String hint, int type) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setInputType(type);
        e.setSingleLine(true);
        e.setTextColor(Ui.TEXT);
        e.setHintTextColor(Ui.MUTED);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = Ui.dp(this, 8);
        e.setLayoutParams(lp);
        return e;
    }

    private void say(String s) { runOnUiThread(() -> status.setText(s)); }

    private void fromQr(String raw) {
        Uri u = Uri.parse(raw.trim());
        String hosts = u.getQueryParameter("a"), c = u.getQueryParameter("c"), fp = u.getQueryParameter("f");
        if (!"ensemble".equals(u.getScheme()) || !"pair".equals(u.getHost()) || hosts == null || c == null || fp == null || fp.length() != 64) {
            say("Ensemble 페어링 QR이 아닙니다.");
            return;
        }
        int port;
        try { port = Integer.parseInt(u.getQueryParameter("p")); } catch (Exception e) { port = 47820; }
        // PC가 NAS 중계에 등록돼 있으면 QR에 이 페어링 전용 출입권(10분)이 들어 있다. 집 밖이면 그 출입권으로 중계를 거쳐 페어링한다.
        String[] ticket = null;
        String rh = u.getQueryParameter("rh"), rc = u.getQueryParameter("rc"), rt = u.getQueryParameter("rt"), rk = u.getQueryParameter("rk");
        if (rh != null && rc != null && rt != null && rk != null && rk.length() == 64) {
            int rp;
            try { rp = Integer.parseInt(u.getQueryParameter("rp")); } catch (Exception e) { rp = 47821; }
            ticket = new String[]{rh, String.valueOf(rp), rc, rt, rk};
        }
        pair(hosts.split(","), port, c, fp, ticket);
    }

    private void manual() {
        String a = address.getText().toString().trim().replaceFirst("^https?://", "").replaceAll("/.*$", "");
        String c = code.getText().toString().trim();
        if (a.isEmpty() || c.length() != 6) { say("PC 주소와 6자리 코드를 입력하세요."); return; }
        String host = a;
        int port = 47820;
        int colon = a.lastIndexOf(':');
        if (colon > 0 && a.indexOf(':') == colon) {
            host = a.substring(0, colon);
            try { port = Integer.parseInt(a.substring(colon + 1)); } catch (Exception e) { say("포트 형식이 잘못됐습니다."); return; }
        }
        final String h = host;
        final int p = port;
        say("PC 인증서를 확인하는 중…");
        new Thread(() -> {
            Net.Pinned trust = new Net.Pinned("");
            try {
                Net.post("https://" + h + ":" + p, "/remote/hello", new JSONObject(), trust, null, 4000);
            } catch (Exception e) {
                if (trust.seen.isEmpty()) { say("PC에 연결하지 못했습니다: " + e.getMessage()); return; }
            }
            String fp = trust.seen;
            runOnUiThread(() -> new AlertDialog.Builder(this)
                    .setTitle("PC 인증서 확인")
                    .setMessage("PC의 모바일 연결 화면에 보이는 인증서 지문과 앞 16자리가 같은지 확인하세요.\n\n" + fp.substring(0, 16) + "…\n\n다르면 다른 기기가 PC인 척하고 있는 것이니 연결하지 마세요.")
                    .setPositiveButton("같습니다", (d, w) -> pair(new String[]{h}, p, c, fp, null))
                    .setNegativeButton("취소", null)
                    .show());
        }).start();
    }

    private void pair(String[] hosts, int port, String c, String fp, String[] ticket) {
        say("연결하는 중…");
        new Thread(() -> {
            String last = "";
            String[] lan = hosts;
            for (String host : hosts) {
                if (host.isEmpty()) continue;
                String base = "https://" + host + ":" + port;
                try {
                    JSONObject body = new JSONObject().put("code", c).put("device", (Build.MANUFACTURER + " " + Build.MODEL).trim());
                    JSONObject r = Net.post(base, "/remote/pair", body, new Net.Pinned(fp), null, 3500);
                    Store.save(this, String.join(",", hosts), port, fp, r.getString("token"), r.optString("computer", ""), host);
                    Store.saveRelay(this, r.optJSONObject("relay"));
                    runOnUiThread(() -> { startActivity(new Intent(this, MainActivity.class)); finish(); });
                    return;
                } catch (Net.ServerError e) {
                    say(e.getMessage());
                    return; // 코드가 틀린 경우 다른 주소로 다시 보내지 않는다.
                } catch (Exception e) {
                    last = host + ": " + e.getMessage();
                }
            }
            // 같은 Wi-Fi가 아니면 QR의 출입권으로 NAS 중계를 거쳐 페어링한다. PC 인증서 지문 확인은 그대로다.
            if (ticket != null) {
                try {
                    int local = Tunnel.open(ticket[0], Integer.parseInt(ticket[1]), ticket[2], ticket[3], ticket[4]);
                    String base = "https://127.0.0.1:" + local;
                    String confirm = String.format(java.util.Locale.ROOT, "%04d", new java.security.SecureRandom().nextInt(10000));
                    JSONObject body = new JSONObject().put("code", c).put("device", (Build.MANUFACTURER + " " + Build.MODEL).trim()).put("confirm", confirm);
                    say("확인 번호 " + confirm + "\n\nPC 화면의 승인 창에 같은 번호가 보이면 \"허용\"을 눌러 주세요(2분 안에).");
                    JSONObject r = Net.post(base, "/remote/pair", body, new Net.Pinned(fp), null, 130000);
                    Store.save(this, String.join(",", lan), port, fp, r.getString("token"), r.optString("computer", ""), lan.length > 0 ? lan[0] : "");
                    Store.saveRelay(this, r.optJSONObject("relay"));
                    Tunnel.close(); // 출입권 터널은 닫고, 앱은 이 기기 전용 키로 다시 연다.
                    runOnUiThread(() -> { startActivity(new Intent(this, MainActivity.class)); finish(); });
                    return;
                } catch (Net.ServerError e) {
                    Tunnel.close();
                    say(e.getMessage());
                    return;
                } catch (Exception e) {
                    Tunnel.close();
                    last = "NAS 중계: " + e.getMessage();
                }
            }
            say("PC에 연결하지 못했습니다. 같은 Wi-Fi(또는 Tailscale)인지, PC에서 모바일 연결·NAS 중계가 켜져 있는지 확인하세요.\n" + last);
        }).start();
    }
}
