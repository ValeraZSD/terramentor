package com.terramentor.app;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import androidx.activity.result.contract.ActivityResultContract;

/** The phone's own "save as" screen. */
final class SaveDocument extends ActivityResultContract<FilesOut.Held, Uri> {

    @Override
    public Intent createIntent(Context context, FilesOut.Held held) {
        return new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(held.type)
            .putExtra(Intent.EXTRA_TITLE, held.name);
    }

    @Override
    public Uri parseResult(int result, Intent answer) {
        return result == Activity.RESULT_OK && answer != null ? answer.getData() : null;
    }
}
