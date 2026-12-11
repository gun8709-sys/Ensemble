package com.aicompany.mobile;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.DashPathEffect;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.os.SystemClock;
import android.view.View;

/**
 * PC 에 닿지 못했을 때 보이는 그림. PC 와 휴대폰 사이 길(선)이 가운데에서 끊겨 불꽃이 튀고,
 * 휴대폰 화면의 "연결 끊김" 띠(app.js 의 고양이)와 같은 고양이 셋이 기다린다.
 * 샴(안경)은 문서를 등에 진 채 끊긴 곳을 내려다보며 갸웃하고, 회색은 PC 옆 문서 더미 위에서 졸고,
 * 치즈는 휴대폰 쪽에서 왔다 갔다 서성인다. PC 가 꺼졌으면(pcOff) PC 화면이 꺼져 있다.
 * 그림은 300 x 112 칸에 그리고 너비에 맞춰 늘인다. 화면에 보이는 동안만 다시 그린다.
 */
final class CatScene extends View {
    private static final float W = 300, H = 112, GROUND = 100;
    private static final int OUTLINE = 0xFF3A2A22, EYE = 0xFF2E3A66, NOSE = 0xFFE58C8C, PAPER = 0xFFFFFFFF, INK = 0xFF8FA3C0;
    private static final int SIAMESE_FUR = 0xFFFFF1DE, SIAMESE_PT = 0xFF5E4032;
    private static final int GRAY_FUR = 0xFFC9CED8, GRAY_PT = 0xFF5B6170;
    private static final int GINGER_FUR = 0xFFF8CE96, GINGER_PT = 0xFFC8742F;
    private static final int SPARK = 0xFFFFC145;

    private final Paint fill = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint line = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Paint words = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final RectF box = new RectF();
    private final Path tail = new Path(), earLeft = new Path(), earRight = new Path(), eyeShut = new Path(), stand = new Path(), spark = new Path();
    private final long start = SystemClock.uptimeMillis();
    private final float maxWidth;
    private boolean pcOff;

    CatScene(Context c) {
        super(c);
        maxWidth = Ui.dp(c, 360);
        fill.setStyle(Paint.Style.FILL);
        line.setStyle(Paint.Style.STROKE);
        line.setStrokeCap(Paint.Cap.ROUND);
        line.setStrokeJoin(Paint.Join.ROUND);
        words.setTypeface(Typeface.DEFAULT_BOLD);
        words.setTextAlign(Paint.Align.CENTER);
        tail.moveTo(10, 19);
        tail.cubicTo(4.5f, 18.5f, 2.5f, 12.5f, 6.5f, 8.5f);
        earLeft.moveTo(23.6f, 9.6f); earLeft.lineTo(24.4f, 3.4f); earLeft.lineTo(28.6f, 7.2f); earLeft.close();
        earRight.moveTo(30.2f, 6.6f); earRight.lineTo(34.6f, 3.6f); earRight.lineTo(35f, 9.8f); earRight.close();
        eyeShut.moveTo(30.7f, 12.1f); eyeShut.quadTo(32f, 13.4f, 33.3f, 12.1f);
        stand.moveTo(16.5f, 25); stand.lineTo(15.5f, 29.5f); stand.lineTo(24.5f, 29.5f); stand.lineTo(23.5f, 25); stand.close();
        spark.moveTo(164.5f, 93.5f); spark.lineTo(161.5f, 99.5f); spark.lineTo(165.5f, 99.5f); spark.lineTo(162.5f, 105.5f);
        setContentDescription("PC와 휴대폰 사이 길이 끊겨 고양이들이 기다리는 그림");
    }

    /** PC 가 꺼져 있는 그림으로 (켜기 신호를 보냈는데도 켜지지 않았을 때). */
    void setPcOff(boolean off) {
        pcOff = off;
        invalidate();
    }

    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        int width = (int) Math.min(MeasureSpec.getSize(widthSpec), maxWidth);
        setMeasuredDimension(width, Math.round(width * H / W));
    }

    @Override protected void onDraw(Canvas c) {
        float t = (SystemClock.uptimeMillis() - start) / 1000f;
        float s = getWidth() / W;
        c.save();
        c.scale(s, s);
        road(c, t);
        pc(c, t);
        phone(c, t);
        sleeper(c, t);
        peeker(c, t);
        pacer(c, t);
        c.restore();
        if (isShown()) postInvalidateOnAnimation();
    }

    // ---- 그리기 도우미 ----

    private Paint fill(int color) { fill.setColor(color); return fill; }

    private Paint line(int color, float width) {
        line.setColor(color);
        line.setStrokeWidth(width);
        line.setPathEffect(null);
        return line;
    }

    private static int alpha(int color, float a) { return (Math.round(Math.max(0, Math.min(1, a)) * 255) << 24) | (color & 0xFFFFFF); }

    /** 두 색을 섞는다 (CSS color-mix 처럼 a 만큼 앞 색). */
    private static int mix(int front, int back, float a) {
        int r = Math.round(((front >> 16) & 0xFF) * a + ((back >> 16) & 0xFF) * (1 - a));
        int g = Math.round(((front >> 8) & 0xFF) * a + ((back >> 8) & 0xFF) * (1 - a));
        int b = Math.round((front & 0xFF) * a + (back & 0xFF) * (1 - a));
        return 0xFF000000 | (r << 16) | (g << 8) | b;
    }

    private static float smooth(float x) {
        x = Math.max(0, Math.min(1, x));
        return x * x * (3 - 2 * x);
    }

    private void roundRect(Canvas c, float l, float t, float r, float b, float radius, int color, int stroke, float width) {
        box.set(l, t, r, b);
        c.drawRoundRect(box, radius, radius, fill(color));
        if (width > 0) c.drawRoundRect(box, radius, radius, line(stroke, width));
    }

    // ---- 길: PC 쪽 선은 흐르다 끊긴 곳에서 멈추고, 플러그와 콘센트 사이에 불꽃이 튄다 ----

    private void road(Canvas c, float t) {
        int dash = alpha(Ui.MUTED, 0.55f);
        Paint p = line(dash, 2);
        p.setStrokeCap(Paint.Cap.BUTT);
        p.setPathEffect(new DashPathEffect(new float[]{5, 4}, -(t * 14) % 9));
        c.drawLine(56, GROUND, 148, GROUND, p);
        p.setPathEffect(new DashPathEffect(new float[]{5, 4}, 0));
        c.drawLine(178, GROUND, 262, GROUND, p);
        p.setPathEffect(null);
        p.setStrokeCap(Paint.Cap.ROUND);

        // 플러그: 살짝 흔들리며 매달려 있다
        int metal = Ui.MUTED;
        c.save();
        c.rotate(5 * (float) Math.sin(t * 1.4f), 148, GROUND);
        c.drawLine(148, GROUND, 151, GROUND, line(metal, 2));
        roundRect(c, 150.5f, 97, 156.5f, 103, 1.2f, metal, 0, 0);
        c.drawLine(156.5f, 98.6f, 159, 98.6f, line(metal, 1.2f));
        c.drawLine(156.5f, 101.4f, 159, 101.4f, line(metal, 1.2f));
        c.restore();
        // 콘센트
        roundRect(c, 169.5f, 96.5f, 175.5f, 103.5f, 1.2f, Ui.PANEL, metal, 1.4f);
        c.drawRect(170.6f, 98, 172, 99.2f, fill(metal));
        c.drawRect(170.6f, 100.8f, 172, 102, fill(metal));
        c.drawLine(175.5f, GROUND, 178, GROUND, line(metal, 2));

        // 불꽃: 2.6초마다 잠깐 파직파직
        float burst = t % 2.6f;
        if (burst < 0.9f && ((int) (t * 10)) % 3 != 1) {
            c.drawPath(spark, line(SPARK, 1.7f));
            float k = burst / 0.9f;
            c.drawCircle(160 - 3 * k, 96 - 4 * k, 0.9f, fill(alpha(SPARK, 1 - k)));
            c.drawCircle(167 + 3 * k, 97 - 5 * k, 0.8f, fill(alpha(SPARK, 1 - k)));
            c.drawCircle(166 + 2 * k, 104 + 2 * k, 0.7f, fill(alpha(SPARK, 1 - k)));
        }
    }

    // ---- PC (app.js 의 ROAD_PC) ----

    private void pc(Canvas c, float t) {
        c.save();
        c.translate(4, 58);
        c.scale(1.2f, 1.2f);
        roundRect(c, 2, 2, 38, 25, 3.5f, Ui.PANEL, Ui.TEXT, 1.6f);
        roundRect(c, 5, 5, 35, 22, 1.6f, pcOff ? 0xFF0B0F1C : 0xFF1A2440, 0, 0);
        if (pcOff) {
            // 꺼진 화면에 작은 z
            words.setTextSize(5);
            words.setColor(alpha(Ui.MUTED, 0.5f + 0.5f * (float) Math.sin(t * 2)));
            c.drawText("z", 20, 16, words);
        } else {
            c.drawLine(8.5f, 9.5f, 16.5f, 9.5f, line(0xFF7CF29A, 2));
            c.drawLine(19, 9.5f, 25, 9.5f, line(0xFFFFE07A, 2));
            c.drawLine(10.5f, 13.5f, 21.5f, 13.5f, line(0xFFFF9BD2, 2));
            c.drawLine(8.5f, 17.5f, 14.5f, 17.5f, line(0xFF8FD3FF, 2));
            if (t % 1 < 0.5f) roundRect(c, 16.5f, 16, 18.5f, 19, 0.5f, 0xFFFFFFFF, 0, 0);
        }
        c.drawPath(stand, fill(Ui.PANEL));
        c.drawPath(stand, line(Ui.TEXT, 1.6f));
        roundRect(c, 11, 29.5f, 29, 32.5f, 1.5f, Ui.PANEL, Ui.TEXT, 1.6f);
        c.restore();
    }

    // ---- 휴대폰 (app.js 의 ROAD_PHONE): 화면에서 점 셋이 차례로 깜빡이며 기다린다 ----

    private void phone(Canvas c, float t) {
        c.save();
        c.translate(266, 57);
        c.scale(1.2f, 1.2f);
        roundRect(c, 2, 1.5f, 22, 34.5f, 4, Ui.PANEL, Ui.TEXT, 1.6f);
        roundRect(c, 4.5f, 5, 19.5f, 29, 1.8f, mix(Ui.ACCENT, Ui.PANEL, 0.2f), 0, 0);
        int bar = mix(Ui.ACCENT, Ui.PANEL, 0.45f);
        roundRect(c, 7, 9, 17, 11.4f, 1.2f, bar, 0, 0);
        roundRect(c, 7, 13.5f, 14, 15.9f, 1.2f, bar, 0, 0);
        for (int i = 0; i < 3; i++) {
            float k = (float) Math.max(0, Math.sin((t * 3.2f) - i * 0.9f));
            c.drawCircle(8.8f + i * 3.2f, 22.5f, 0.9f + 0.35f * k, fill(alpha(Ui.ACCENT, 0.35f + 0.65f * k)));
        }
        c.drawCircle(12, 31.7f, 1, fill(Ui.PANEL));
        c.drawCircle(12, 31.7f, 1, line(Ui.TEXT, 1.6f));
        c.restore();
    }

    // ---- 고양이 셋 ----

    /** 회색: PC 옆 문서 더미 위에서 식빵 자세로 졸고, Zzz 가 피어오른다. */
    private void sleeper(Canvas c, float t) {
        for (int i = 0; i < 3; i++) {
            float y = GROUND - 3.2f * (i + 1);
            roundRect(c, 59 + (i == 1 ? 1.5f : 0), y, 84 + (i == 2 ? -1 : 0), y + 3.2f, 0.8f, PAPER, OUTLINE, 0.9f);
        }
        float top = GROUND - 9.6f;
        float sc = 0.9f;
        float breathe = 1 + 0.035f * (float) Math.sin(t * 2.1f);
        float x = 53, y = top + 1 - 25.7f * sc;
        cat(c, x, y, sc, false, GRAY_FUR, GRAY_PT, false, 0, 14, true, true, false, -18 + 4 * (float) Math.sin(t * 0.9f), breathe);
        // Zzz: 차례로 떠오르며 흐려진다 (고양이 그림 칸 기준 34, 6 에서)
        for (int i = 0; i < 3; i++) {
            float u = ((t + i * 0.8f) % 2.4f) / 2.4f;
            float a = u < 0.2f ? u / 0.2f : 1 - (u - 0.2f) / 0.8f;
            words.setTextSize(5.5f + 2.5f * u + i * 0.6f);
            words.setColor(alpha(Ui.MUTED, a));
            c.drawText(i == 2 ? "Z" : "z", x + (34 + 4 * u + i * 1.5f) * sc, y + (6 - 14 * u) * sc, words);
        }
    }

    /** 샴(안경): 문서를 등에 진 채 끊긴 곳 앞에서 내려다보고, 고개를 들어 갸웃(?)하다가 콩 뛴다. */
    private void peeker(Canvas c, float t) {
        float q = t % 5f;
        float head;
        if (q < 0.4f) head = 18 * smooth(q / 0.4f);
        else if (q < 1.6f) head = 18 + 3 * (float) Math.sin((q - 0.4f) * 9);
        else if (q < 2.0f) head = 18 * (1 - smooth((q - 1.6f) / 0.4f));
        else head = -6 * smooth((q - 2.0f) / 0.3f) * (q < 4.6f ? 1 : 1 - smooth((q - 4.6f) / 0.4f));
        float hop = q >= 3.6f && q < 4.0f ? -5 * (float) Math.sin(Math.PI * (q - 3.6f) / 0.4f) : 0;
        boolean blink = (t % 3.7f) < 0.13f;
        float x = 111, y = GROUND - 29 + hop;
        cat(c, x, y, 1, false, SIAMESE_FUR, SIAMESE_PT, true, hop < 0 ? -10 : 0, head, blink, false, true, 10 * (float) Math.sin(t * 2.2f), 1);
        if (q >= 2.0f && q < 4.8f) {
            float a = Math.min(1, (q - 2.0f) / 0.25f) * Math.min(1, (4.8f - q) / 0.25f);
            words.setTextSize(10);
            words.setColor(alpha(Ui.ACCENT, a));
            c.drawText("?", x + 36, y - 3 + 1.2f * (float) Math.sin(t * 5), words);
        }
    }

    /** 치즈: 휴대폰 쪽 길을 왔다 갔다 서성인다. 휴대폰 앞에서는 올려다보고, 끊긴 곳 앞에서는 내려다본다. */
    private void pacer(Canvas c, float t) {
        float p = t % 6f;
        float x0 = 182, x1 = 222, x;
        boolean right, walking;
        if (p < 2.4f) { x = x0 + (x1 - x0) * smooth(p / 2.4f); right = true; walking = true; }
        else if (p < 3f) { x = x1; right = true; walking = false; }
        else if (p < 5.4f) { x = x1 - (x1 - x0) * smooth((p - 3f) / 2.4f); right = false; walking = true; }
        else { x = x0; right = false; walking = false; }
        float step = (float) Math.sin(t * 2 * Math.PI / 0.64f);
        float legs = walking ? 24 * step : 0;
        float bob = walking ? -0.7f * Math.abs(step) : 0;
        float head = walking ? 0 : (right ? -8 : 10);
        float sc = 0.95f;
        cat(c, x, GROUND - 29 * sc + bob, sc, !right, GINGER_FUR, GINGER_PT, false, legs, head, (t % 4.3f) < 0.13f, false, false, 12 * (float) Math.sin(t * 3), 1);
    }

    /**
     * 고양이 하나 (app.js 의 PORTER_CAT 과 같은 40 x 32 그림). legs: 다리 흔드는 각도, head: 고개 각도(+ 는 아래로),
     * loaf: 다리를 감춘 식빵 자세, doc: 등에 문서, breathe: 몸이 숨 쉬는 세로 배율.
     */
    private void cat(Canvas c, float x, float y, float sc, boolean flip, int fur, int pt, boolean siamese,
                     float legs, float head, boolean eyesShut, boolean loaf, boolean doc, float tailAngle, float breathe) {
        c.save();
        c.translate(x, y);
        c.scale(sc, sc);
        if (flip) { c.translate(40, 0); c.scale(-1, 1); }
        if (loaf) c.translate(0, 3.2f);
        c.save();
        c.rotate(tailAngle, 10, 19);
        c.drawPath(tail, line(pt, 3));
        c.restore();
        if (!loaf) {
            float[] xs = {11, 14.8f, 22.5f, 26.3f};
            for (int i = 0; i < 4; i++) {
                c.save();
                c.rotate(i == 0 || i == 3 ? legs : -legs, xs[i] + 1.7f, 23);
                roundRect(c, xs[i], 22, xs[i] + 3.4f, 29, 1.6f, pt, OUTLINE, 1.1f);
                c.restore();
            }
        }
        c.save();
        c.scale(1, breathe, 19.5f, 25.7f);
        box.set(8.5f, 13.3f, 30.5f, 25.7f);
        c.drawOval(box, fill(fur));
        c.drawOval(box, line(OUTLINE, 1.2f));
        c.restore();
        c.save();
        c.rotate(head, 26, 18);
        for (Path ear : new Path[]{earLeft, earRight}) {
            c.drawPath(ear, fill(pt));
            c.drawPath(ear, line(OUTLINE, 1.1f));
        }
        c.drawCircle(29.5f, 13, 6.8f, fill(fur));
        c.drawCircle(29.5f, 13, 6.8f, line(OUTLINE, 1.2f));
        if (siamese) {
            box.set(29.9f, 12.5f, 36.5f, 17.5f);
            c.drawOval(box, fill(alpha(pt, 0.55f)));
        }
        if (eyesShut) c.drawPath(eyeShut, line(EYE, 1.1f));
        else c.drawCircle(32, 12, 1, fill(EYE));
        if (siamese) {
            c.drawCircle(32, 12, 2.5f, fill(0x59BFF3FF));
            c.drawCircle(32, 12, 2.5f, line(OUTLINE, 0.9f));
        }
        c.drawCircle(36, 14.6f, 0.8f, fill(NOSE));
        c.restore();
        if (doc) {
            c.save();
            c.rotate(-8, 17, 9);
            roundRect(c, 12, 3, 22, 15, 1, PAPER, OUTLINE, 1);
            Paint ink = line(INK, 1.1f);
            c.drawLine(14.2f, 6.6f, 19.8f, 6.6f, ink);
            c.drawLine(14.2f, 9.2f, 19.8f, 9.2f, ink);
            c.drawLine(14.2f, 11.8f, 17.8f, 11.8f, ink);
            c.restore();
        }
        c.restore();
    }
}
