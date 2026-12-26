package com.eason.nowshare;

import android.app.job.JobParameters;
import android.app.job.JobService;

// The periodic upload while the app is closed.
public class HealthJobService extends JobService {
    @Override
    public boolean onStartJob(JobParameters params) {
        HealthUploader.sync(this, true, () -> jobFinished(params, false));
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
