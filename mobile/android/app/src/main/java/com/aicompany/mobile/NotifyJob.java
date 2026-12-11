package com.aicompany.mobile;

import android.app.job.JobParameters;
import android.app.job.JobService;

/**
 * 백그라운드 확인 작업.
 * - "앱을 닫아도 확인": Android가 정한 때(고른 간격)에 한 번 PC에 물어 바뀐 점을 알린다.
 *   15분 이상이면 Android 의 반복 예약을 쓰고, 그보다 짧으면(1분부터) 확인이 끝날 때마다 다음 확인을 다시 건다.
 * - "앱이 켜져 있을 때": 약 1분 뒤 한 번 확인하고 다음 확인을 다시 예약한다(백그라운드에서 앱 실행이 얼어도 알림이 오게).
 */
public class NotifyJob extends JobService {
    @Override public boolean onStartJob(JobParameters params) {
        String mode = Notify.mode(this);
        if (!Notify.PERIODIC.equals(mode) && !Notify.APP.equals(mode)) return false;
        new Thread(() -> {
            String base = Notify.reach(this);
            if (base == null) Notify.markChecked(this, false);
            boolean ok = base != null && Notify.check(this, base);
            boolean chained = Notify.chained(this);
            jobFinished(params, !ok && !chained);
            if (chained) Notify.scheduleNext(this);
        }, "ensemble-notify-job").start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters params) {
        boolean chained = Notify.chained(this);
        if (chained) Notify.scheduleNext(this);
        return !chained;
    }
}
