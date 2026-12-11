package com.aicompany.mobile;

import android.animation.ObjectAnimator;
import android.animation.ValueAnimator;
import android.app.Activity;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.animation.LinearInterpolator;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

/**
 * 레이아웃 XML 없이 화면을 만드는 작은 도우미.
 * 색은 PC가 내려주는 휴대폰 화면(app.css)과 같다. 메뉴 › 테마에서 고른 밝기·색을 따르고,
 * 밝기를 "휴대폰 설정"으로 두면 휴대폰이 어두운 모드일 때 어두운 색을 쓴다.
 */
final class Ui {
    private Ui() {}

    static boolean night;
    static int BG, PANEL, LINE, TEXT, MUTED, ACCENT, ACCENT_TEXT, OK, BAD;
    /** 색 테마의 그라데이션 세 색 (app.css 의 --g1·--g2·--g3). 종이는 null (강조색 한 가지). */
    static int[] GRAD;
    static { apply(false, "paper"); }

    /** 색 테마의 강조색 {밝을 때, 어두울 때}. app.css 의 data-palette 와 같다. 종이는 아래 기본 색을 쓴다. */
    private static String[] accentOf(String palette) {
        switch (palette) {
            case "aurora": return new String[]{"#6D5CF5", "#9A8CFF"};
            case "ocean": return new String[]{"#2563EB", "#60A5FA"};
            case "forest": return new String[]{"#0F9F7A", "#34D399"};
            case "blossom": return new String[]{"#DB2777", "#F472B6"};
            case "sunset": return new String[]{"#E5484D", "#FF8A8F"};
            case "nebula": return new String[]{"#7C3AED", "#B794FF"};
            default: return null;
        }
    }

    /** 색 테마의 그라데이션 (app.js 의 THEME_PALETTES 와 같다). */
    private static String[] gradOf(String palette) {
        switch (palette) {
            case "aurora": return new String[]{"#7C5CFF", "#4F8CFF", "#22C3B5"};
            case "ocean": return new String[]{"#22D3EE", "#3B82F6", "#6366F1"};
            case "forest": return new String[]{"#34D399", "#14B8A6", "#A3E635"};
            case "blossom": return new String[]{"#F472B6", "#E879F9", "#A78BFA"};
            case "sunset": return new String[]{"#FF5E7E", "#FF8A4C", "#FFC145"};
            case "nebula": return new String[]{"#6366F1", "#A855F7", "#EC4899"};
            default: return null;
        }
    }

    private static void apply(boolean dark, String palette) {
        night = dark;
        String[] grad = gradOf(palette);
        GRAD = grad == null ? null : new int[]{Color.parseColor(grad[0]), Color.parseColor(grad[1]), Color.parseColor(grad[2])};
        String[] accent = accentOf(palette);
        if (accent == null) {
            BG = Color.parseColor(dark ? "#1B1814" : "#FAF7EF");
            PANEL = Color.parseColor(dark ? "#2A251F" : "#FFFDF7");
            LINE = Color.parseColor(dark ? "#3D362D" : "#DDD4C2");
            TEXT = Color.parseColor(dark ? "#EDE6D8" : "#3B3228");
            MUTED = Color.parseColor(dark ? "#A89B87" : "#6B5E4E");
            ACCENT = Color.parseColor(dark ? "#D2A566" : "#795323");
            ACCENT_TEXT = Color.parseColor(dark ? "#1B1814" : "#FFFDF7");
        } else {
            BG = Color.parseColor(dark ? "#101114" : "#F7F7F9");
            PANEL = Color.parseColor(dark ? "#1E1F25" : "#FFFFFF");
            LINE = Color.parseColor(dark ? "#2E3038" : "#D9DBE2");
            TEXT = Color.parseColor(dark ? "#ECECEF" : "#1E1F24");
            MUTED = Color.parseColor(dark ? "#A1A1AA" : "#5C5F6B");
            ACCENT = Color.parseColor(dark ? accent[1] : accent[0]);
            ACCENT_TEXT = Color.parseColor(dark ? "#111216" : "#FFFFFF");
        }
        OK = Color.parseColor(dark ? "#4CBF6C" : "#2E9E4F");
        BAD = Color.parseColor(dark ? "#F0705A" : "#C4432B");
    }

    static android.content.SharedPreferences themePrefs(Context c) { return c.getSharedPreferences("ui", Context.MODE_PRIVATE); }
    /** 고른 밝기: system(휴대폰 설정) | light | dark. */
    static String themeMode(Context c) {
        String m = themePrefs(c).getString("mode", "system");
        return "light".equals(m) || "dark".equals(m) ? m : "system";
    }
    static String themePalette(Context c) {
        String p = themePrefs(c).getString("palette", "paper");
        return accentOf(p) != null ? p : "paper";
    }
    /** 휴대폰 화면(메뉴 › 테마)에서 고른 테마를 저장한다. 모르는 값은 기본으로 둔다. */
    static void saveTheme(Context c, String mode, String palette) {
        themePrefs(c).edit().putString("mode", mode == null ? "system" : mode).putString("palette", palette == null ? "paper" : palette).apply();
    }

    /** 화면을 만들기 전에 부른다. 고른 테마(밝기가 "휴대폰 설정"이면 휴대폰의 밝은·어두운 모드)에 맞춰 색과 상태 표시줄 글자색을 고른다. */
    static void init(Activity a) {
        String mode = themeMode(a);
        boolean systemDark = (a.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
        apply("dark".equals(mode) || ("system".equals(mode) && systemDark), themePalette(a));
        a.getWindow().getDecorView().setBackgroundColor(BG);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(a.getWindow(), a.getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(!night);
        bars.setAppearanceLightNavigationBars(!night);
    }

    static int dp(Context a, float v) { return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, a.getResources().getDisplayMetrics())); }

    /** 상태 표시줄·내비게이션 바·키보드에 가리지 않도록 안쪽 여백을 준다(Android 15 전체 화면 대응). */
    static void fitSystemBars(View root) {
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets b = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.ime() | WindowInsetsCompat.Type.displayCutout());
            v.setPadding(b.left, b.top, b.right, b.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
    }

    static LinearLayout column(Activity a) {
        LinearLayout l = new LinearLayout(a);
        l.setOrientation(LinearLayout.VERTICAL);
        l.setBackgroundColor(BG);
        int p = dp(a, 24);
        l.setPadding(p, p, p, p);
        return l;
    }

    static TextView text(Activity a, String s, float size, int color) {
        TextView t = new TextView(a);
        t.setText(s);
        t.setTextSize(size);
        t.setTextColor(color);
        t.setLineSpacing(0, 1.3f);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(a, 12);
        t.setLayoutParams(lp);
        return t;
    }

    static Button button(Activity a, String s, boolean primary, View.OnClickListener click) {
        Button b = new Button(a);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextSize(15);
        b.setTextColor(primary ? ACCENT_TEXT : TEXT);
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(a, 10));
        bg.setColor(primary ? ACCENT : PANEL);
        bg.setStroke(dp(a, 1), primary ? ACCENT : LINE);
        b.setBackground(bg);
        b.setMinHeight(dp(a, 50));
        b.setGravity(Gravity.CENTER);
        b.setOnClickListener(click);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(a, 10);
        b.setLayoutParams(lp);
        return b;
    }

    // ---- 연결 실패 화면의 바탕·단추 ----

    /**
     * 휴대폰 화면(app.css 의 body)과 같은 바탕: 색 테마면 모서리에서 그라데이션 빛이 번진다. 종이는 강조색 빛을 옅게.
     */
    static final class Glow extends android.graphics.drawable.Drawable {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);

        @Override public void draw(Canvas c) {
            android.graphics.Rect b = getBounds();
            c.drawColor(BG);
            if (GRAD == null) {
                blob(c, b, 0, 0, 0.75f, 0.45f, ACCENT, night ? 0.16f : 0.10f, 0.7f);
                blob(c, b, 1, 1, 0.8f, 0.45f, ACCENT, night ? 0.12f : 0.08f, 0.72f);
                return;
            }
            float g = night ? 0.46f : 0.34f;
            blob(c, b, 0, 0, 0.75f, 0.5f, GRAD[0], g, 0.7f);
            blob(c, b, 0.85f, 0.05f, 0.65f, 0.4f, GRAD[1], g * 0.75f, 0.7f);
            blob(c, b, 1, 1, 0.8f, 0.5f, GRAD[2], g * 0.88f, 0.72f);
            blob(c, b, 0.1f, 1, 0.65f, 0.4f, GRAD[1], g * 0.58f, 0.7f);
        }

        /** CSS 의 radial-gradient(rx ry at cx cy, 색 a, 투명 stop) 하나. */
        private void blob(Canvas c, android.graphics.Rect b, float cx, float cy, float rx, float ry, int color, float a, float stop) {
            int from = (Math.round(a * 255) << 24) | (color & 0xFFFFFF);
            paint.setShader(new android.graphics.RadialGradient(0, 0, 1, new int[]{from, color & 0xFFFFFF}, new float[]{0, stop}, android.graphics.Shader.TileMode.CLAMP));
            c.save();
            c.translate(b.left + cx * b.width(), b.top + cy * b.height());
            c.scale(Math.max(1, rx * b.width()), Math.max(1, ry * b.height()));
            c.drawCircle(0, 0, 1, paint);
            c.restore();
        }

        @Override public void setAlpha(int alpha) {}
        @Override public void setColorFilter(android.graphics.ColorFilter filter) {}
        @Override public int getOpacity() { return android.graphics.PixelFormat.OPAQUE; }
    }

    /** 그림 글자 종류. */
    static final int ICON_RETRY = 0, ICON_POWER = 1, ICON_DOWNLOAD = 2, ICON_LINK = 3, ICON_PAIR = 4;

    /** 휴대폰 화면의 그림 글자와 같은 굵기(24 칸에 선 2)로 그리는 작은 그림. */
    static final class Icon extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF box = new RectF();
        private final Path path = new Path();
        private final int kind;

        Icon(Context c, int kind, int color) {
            super(c);
            this.kind = kind;
            paint.setStyle(Paint.Style.STROKE);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
            paint.setStrokeWidth(2);
            paint.setColor(color);
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        @Override protected void onDraw(Canvas c) {
            float s = Math.min(getWidth(), getHeight()) / 24f;
            c.save();
            c.translate((getWidth() - 24 * s) / 2, (getHeight() - 24 * s) / 2);
            c.scale(s, s);
            path.reset();
            switch (kind) {
                case ICON_RETRY:
                    // 다시: 거의 한 바퀴 도는 화살표 (app.js 의 rotate)
                    box.set(4, 4, 20, 20);
                    path.addArc(box, -7, -313);
                    path.moveTo(20, 4); path.lineTo(20, 11); path.lineTo(13, 11);
                    break;
                case ICON_POWER:
                    box.set(4, 5, 20, 21);
                    path.addArc(box, -50, 280);
                    path.moveTo(12, 3); path.lineTo(12, 12);
                    break;
                case ICON_DOWNLOAD:
                    path.moveTo(12, 4); path.lineTo(12, 15);
                    path.moveTo(7, 10); path.lineTo(12, 15); path.lineTo(17, 10);
                    path.moveTo(5, 20); path.lineTo(19, 20);
                    break;
                case ICON_LINK:
                    c.rotate(-45, 12, 12);
                    box.set(2.5f, 9, 13.5f, 15); path.addRoundRect(box, 3, 3, Path.Direction.CW);
                    box.set(10.5f, 9, 21.5f, 15); path.addRoundRect(box, 3, 3, Path.Direction.CW);
                    break;
                default:
                    // 다시 페어링: QR 모서리 셋과 점
                    for (float[] r : new float[][]{{4, 4}, {14, 4}, {4, 14}}) { box.set(r[0], r[1], r[0] + 6, r[1] + 6); path.addRoundRect(box, 1.2f, 1.2f, Path.Direction.CW); }
                    path.moveTo(15, 15); path.lineTo(15.01f, 15);
                    path.moveTo(19, 19); path.lineTo(19.01f, 19);
                    path.moveTo(19, 15); path.lineTo(19.01f, 15);
            }
            c.drawPath(path, paint);
            c.restore();
        }
    }

    /** 큰 단추: 그림 + 짧은 글. 색 테마면 그라데이션, 종이면 강조색. */
    static LinearLayout primary(Activity a, int icon, String label, View.OnClickListener click) {
        LinearLayout b = new LinearLayout(a);
        b.setOrientation(LinearLayout.HORIZONTAL);
        b.setGravity(Gravity.CENTER);
        b.setMinimumHeight(dp(a, 54));
        b.setPadding(dp(a, 20), 0, dp(a, 20), 0);
        GradientDrawable bg = GRAD != null ? new GradientDrawable(GradientDrawable.Orientation.TL_BR, GRAD) : new GradientDrawable();
        if (GRAD == null) bg.setColor(ACCENT);
        bg.setCornerRadius(dp(a, 16));
        b.setBackground(new android.graphics.drawable.RippleDrawable(android.content.res.ColorStateList.valueOf(0x40FFFFFF), bg, null));
        b.setElevation(dp(a, 3));
        int color = GRAD != null ? Color.WHITE : ACCENT_TEXT;
        b.addView(new Icon(a, icon, color), new LinearLayout.LayoutParams(dp(a, 21), dp(a, 21)));
        TextView t = new TextView(a);
        t.setText(label);
        t.setTextSize(16);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setTextColor(color);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
        lp.leftMargin = dp(a, 10);
        b.addView(t, lp);
        b.setClickable(true);
        b.setFocusable(true);
        b.setContentDescription(label);
        b.setOnClickListener(click);
        return b;
    }

    /** 그림만 있는 둥근 단추. 무엇인지는 길게 누르면 이름표로 보인다. */
    static FrameLayout round(Activity a, int icon, String tip, View.OnClickListener click) {
        FrameLayout f = new FrameLayout(a);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(PANEL);
        bg.setStroke(dp(a, 1), LINE);
        f.setBackground(new android.graphics.drawable.RippleDrawable(android.content.res.ColorStateList.valueOf((ACCENT & 0xFFFFFF) | 0x33000000), bg, null));
        f.addView(new Icon(a, icon, TEXT), new FrameLayout.LayoutParams(dp(a, 22), dp(a, 22), Gravity.CENTER));
        f.setClickable(true);
        f.setFocusable(true);
        f.setContentDescription(tip);
        f.setTooltipText(tip);
        f.setOnClickListener(click);
        return f;
    }

    /** 확인할 것 목록 칸: 번호 동그라미 + 글. */
    static LinearLayout checklist(Activity a, String[] items) {
        LinearLayout card = new LinearLayout(a);
        card.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setCornerRadius(dp(a, 16));
        bg.setColor((PANEL & 0xFFFFFF) | (GRAD != null ? 0xD0000000 : 0xFF000000));
        bg.setStroke(dp(a, 1), LINE);
        card.setBackground(bg);
        int pad = dp(a, 14);
        card.setPadding(pad, dp(a, 12), pad, dp(a, 12));
        for (int i = 0; i < items.length; i++) {
            LinearLayout row = new LinearLayout(a);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            TextView n = new TextView(a);
            n.setText(String.valueOf(i + 1));
            n.setTextSize(12);
            n.setTypeface(Typeface.DEFAULT_BOLD);
            n.setTextColor(ACCENT);
            n.setGravity(Gravity.CENTER);
            GradientDrawable dot = new GradientDrawable();
            dot.setShape(GradientDrawable.OVAL);
            dot.setColor((ACCENT & 0xFFFFFF) | 0x26000000);
            n.setBackground(dot);
            row.addView(n, new LinearLayout.LayoutParams(dp(a, 22), dp(a, 22)));
            TextView t = new TextView(a);
            t.setText(items[i]);
            t.setTextSize(14);
            t.setTextColor(TEXT);
            t.setLineSpacing(0, 1.25f);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, -2, 1);
            lp.leftMargin = dp(a, 10);
            row.addView(t, lp);
            LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-1, -2);
            if (i > 0) rp.topMargin = dp(a, 9);
            card.addView(row, rp);
        }
        return card;
    }

    // ---- 로딩 화면 ----

    /** 단계 표시 동그라미의 상태. */
    static final int WAIT = 0, ACTIVE = 1, DONE = 2, RETRY = 3;

    /** 단계 동그라미: 기다림(빈 원), 하는 중(도는 고리), 끝(초록 체크), 다시 시도(붉은 고리). */
    static final class StepDot extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final RectF box = new RectF();
        private final Path check = new Path();
        private int state = WAIT;
        private ObjectAnimator spin;

        StepDot(Context c) { super(c); }

        void setState(int value) {
            state = value;
            boolean turning = value == ACTIVE || value == RETRY;
            if (turning && spin == null) {
                spin = ObjectAnimator.ofFloat(this, View.ROTATION, 0f, 360f);
                spin.setInterpolator(new LinearInterpolator());
                spin.setRepeatCount(ValueAnimator.INFINITE);
            }
            if (spin != null) {
                spin.setDuration(value == RETRY ? 1400 : 800);
                if (turning && !spin.isStarted()) spin.start();
                if (!turning) { spin.cancel(); setRotation(0); }
            }
            invalidate();
        }

        @Override protected void onDraw(Canvas canvas) {
            float w = getWidth(), stroke = dp(getContext(), 2);
            box.set(stroke / 2, stroke / 2, w - stroke / 2, w - stroke / 2);
            paint.setStrokeWidth(stroke);
            if (state == DONE) {
                paint.setStyle(Paint.Style.FILL);
                paint.setColor(OK);
                canvas.drawOval(box, paint);
                paint.setStyle(Paint.Style.STROKE);
                paint.setColor(Color.WHITE);
                paint.setStrokeCap(Paint.Cap.ROUND);
                paint.setStrokeJoin(Paint.Join.ROUND);
                check.reset();
                check.moveTo(w * 0.28f, w * 0.52f);
                check.lineTo(w * 0.44f, w * 0.68f);
                check.lineTo(w * 0.73f, w * 0.36f);
                canvas.drawPath(check, paint);
                return;
            }
            paint.setStyle(Paint.Style.STROKE);
            if (state == WAIT) {
                paint.setColor(LINE);
                canvas.drawOval(box, paint);
            } else {
                paint.setColor(state == RETRY ? BAD : ACCENT);
                canvas.drawArc(box, 0, 270, false, paint);
            }
        }
    }

    /**
     * 연결하는 동안 보이는 화면. PC가 내려주는 휴대폰 화면의 로딩 화면(index.html 의 #splash)과 같은 모양·자리라,
     * 웹 화면이 뜨면 그대로 이어진다. 단계: PC와 연결 → 화면 받기 → PC 상태 받기.
     */
    static final class Loading {
        final FrameLayout view;
        private final StepDot[] dots = new StepDot[3];
        private final TextView[] labels = new TextView[3];
        private final TextView note, slow;
        private final Runnable showSlow;

        Loading(Activity a) {
            view = new FrameLayout(a);
            view.setBackgroundColor(BG);
            view.setClickable(true);
            LinearLayout col = new LinearLayout(a);
            col.setOrientation(LinearLayout.VERTICAL);
            col.setGravity(Gravity.CENTER_HORIZONTAL);
            int pad = dp(a, 24);
            col.setPadding(pad, pad, pad, pad);
            view.addView(col, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER));

            ImageView mark = new ImageView(a);
            mark.setImageResource(R.drawable.ic_app);
            col.addView(mark, gap(a, 68, 68, 0));
            ObjectAnimator breathe = ObjectAnimator.ofPropertyValuesHolder(mark,
                    android.animation.PropertyValuesHolder.ofFloat(View.SCALE_X, 1f, 0.94f),
                    android.animation.PropertyValuesHolder.ofFloat(View.SCALE_Y, 1f, 0.94f));
            breathe.setDuration(800);
            breathe.setRepeatMode(ValueAnimator.REVERSE);
            breathe.setRepeatCount(ValueAnimator.INFINITE);
            breathe.start();

            TextView title = new TextView(a);
            title.setText("앙상블");
            title.setTextSize(20);
            title.setTextColor(TEXT);
            title.setTypeface(Typeface.DEFAULT_BOLD);
            // 줄 높이를 웹 화면(line-height 1.5)과 맞춰 웹 화면으로 넘어갈 때 글자가 움직이지 않게 한다.
            title.setLineHeight(dp(a, 30));
            col.addView(title, gap(a, -2, -2, 14));

            // 오가는 막대 (웹 화면의 .splash-bar 와 같다)
            FrameLayout track = new FrameLayout(a);
            GradientDrawable trackBg = new GradientDrawable();
            trackBg.setColor(LINE);
            trackBg.setCornerRadius(dp(a, 2));
            track.setBackground(trackBg);
            track.setClipChildren(true);
            View runner = new View(a);
            GradientDrawable runnerBg = new GradientDrawable();
            runnerBg.setColor(ACCENT);
            runnerBg.setCornerRadius(dp(a, 2));
            runner.setBackground(runnerBg);
            track.addView(runner, new FrameLayout.LayoutParams(dp(a, 88), FrameLayout.LayoutParams.MATCH_PARENT));
            col.addView(track, gap(a, 220, 4, 14));
            ObjectAnimator run = ObjectAnimator.ofFloat(runner, View.TRANSLATION_X, -dp(a, 88), dp(a, 220));
            run.setDuration(1100);
            run.setInterpolator(new android.view.animation.AccelerateDecelerateInterpolator());
            run.setRepeatCount(ValueAnimator.INFINITE);
            run.start();

            LinearLayout steps = new LinearLayout(a);
            steps.setOrientation(LinearLayout.VERTICAL);
            String[] names = {"PC와 연결", "화면 받기", "PC 상태 받기"};
            for (int i = 0; i < 3; i++) {
                LinearLayout row = new LinearLayout(a);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setGravity(Gravity.CENTER_VERTICAL);
                dots[i] = new StepDot(a);
                row.addView(dots[i], new LinearLayout.LayoutParams(dp(a, 18), dp(a, 18)));
                labels[i] = new TextView(a);
                labels[i].setText(names[i]);
                labels[i].setTextSize(15);
                labels[i].setLineHeight(dp(a, 22.5f));
                LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
                lp.leftMargin = dp(a, 10);
                row.addView(labels[i], lp);
                LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-2, -2);
                if (i > 0) rp.topMargin = dp(a, 8);
                steps.addView(row, rp);
            }
            col.addView(steps, gap(a, -2, -2, 20));

            note = new TextView(a);
            note.setTextSize(13);
            note.setLineHeight(dp(a, 19.5f));
            note.setTextColor(MUTED);
            note.setGravity(Gravity.CENTER);
            note.setMinLines(1);
            note.setMaxWidth(dp(a, 300));
            col.addView(note, gap(a, -2, -2, 14));

            slow = new TextView(a);
            slow.setText("연결이 느립니다. 조금만 더 기다려 주세요.");
            slow.setTextSize(13);
            slow.setLineHeight(dp(a, 19.5f));
            slow.setTextColor(MUTED);
            slow.setGravity(Gravity.CENTER);
            slow.setAlpha(0f);
            col.addView(slow, gap(a, -2, -2, 14));
            showSlow = () -> slow.animate().alpha(1f).setDuration(300).start();
            view.postDelayed(showSlow, 8000);
            for (int i = 0; i < 3; i++) step(i, i == 0 ? ACTIVE : WAIT);
        }

        private static LinearLayout.LayoutParams gap(Context a, int widthDp, int heightDp, int topDp) {
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(widthDp < 0 ? widthDp : dp(a, widthDp), heightDp < 0 ? heightDp : dp(a, heightDp));
            lp.topMargin = dp(a, topDp);
            lp.gravity = Gravity.CENTER_HORIZONTAL;
            return lp;
        }

        void step(int index, int state) {
            dots[index].setState(state);
            labels[index].setTextColor(state == WAIT ? MUTED : TEXT);
            labels[index].setTypeface(state == ACTIVE || state == RETRY ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        }

        void note(String text) { note.setText(text == null ? "" : text); }

        /** 웹 화면이 그려졌다. 살짝 흐려지며 걷힌다. */
        void dismiss() {
            view.removeCallbacks(showSlow);
            view.animate().alpha(0f).setDuration(200).withEndAction(() -> {
                if (view.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) view.getParent()).removeView(view);
            }).start();
        }
    }
}
