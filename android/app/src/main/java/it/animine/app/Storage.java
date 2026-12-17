package it.animine.app;

import android.content.Context;
import android.os.Build;
import android.os.storage.StorageManager;
import android.os.storage.StorageVolume;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;

/**
 * Dischi dove AniMine può salvare: memoria del dispositivo e chiavette o dischi USB collegati.
 * Su ogni disco Android dà all'app una cartella privata, scrivibile senza permessi speciali.
 */
final class Storage {
    private Storage() {}

    static File defaultFolder(Context context) {
        File external = context.getExternalFilesDir(null);
        File folder = external != null ? external : new File(context.getFilesDir(), "downloads");
        folder.mkdirs();
        return folder;
    }

    static String volumes(Context context) {
        JSONArray list = new JSONArray();
        StorageManager manager = (StorageManager) context.getSystemService(Context.STORAGE_SERVICE);
        File[] folders = context.getExternalFilesDirs(null);
        for (File folder : folders) {
            if (folder == null) continue;
            folder.mkdirs();
            if (!folder.canWrite()) continue;
            String label = "Memoria del dispositivo";
            boolean removable = false;
            if (manager != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                StorageVolume volume = manager.getStorageVolume(folder);
                if (volume != null) {
                    removable = volume.isRemovable();
                    String description = volume.getDescription(context);
                    if (removable && description != null && !description.isEmpty()) label = description;
                    else if (removable) label = "Disco esterno";
                }
            }
            try {
                JSONObject item = new JSONObject();
                item.put("path", folder.getAbsolutePath());
                item.put("label", label);
                item.put("removable", removable);
                item.put("freeBytes", folder.getUsableSpace());
                list.put(item);
            } catch (Exception ignored) {
                // Un disco illeggibile non entra nell'elenco.
            }
        }
        return list.toString();
    }
}
