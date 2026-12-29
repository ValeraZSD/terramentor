package com.terramentor.app;

import android.content.SharedPreferences;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;

/** The phone's stored settings, in memory. A change counts once it is committed or applied. */
final class MemoryPreferences implements SharedPreferences {

    private final Map<String, Object> kept = new HashMap<>();

    @SuppressWarnings("unchecked")
    private <T> T get(String key, T other) {
        return kept.containsKey(key) ? (T) kept.get(key) : other;
    }

    @Override
    public Map<String, ?> getAll() {
        return Map.copyOf(kept);
    }

    @Override
    public String getString(String key, String other) {
        return get(key, other);
    }

    @Override
    public Set<String> getStringSet(String key, Set<String> other) {
        return get(key, other);
    }

    @Override
    public int getInt(String key, int other) {
        return get(key, other);
    }

    @Override
    public long getLong(String key, long other) {
        return get(key, other);
    }

    @Override
    public float getFloat(String key, float other) {
        return get(key, other);
    }

    @Override
    public boolean getBoolean(String key, boolean other) {
        return get(key, other);
    }

    @Override
    public boolean contains(String key) {
        return kept.containsKey(key);
    }

    @Override
    public void registerOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) {}

    @Override
    public void unregisterOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) {}

    @Override
    public Editor edit() {
        Map<String, Object> next = new HashMap<>();
        boolean[] clear = new boolean[1];
        return new Editor() {
            private Editor with(String key, Object value) {
                next.put(key, value);
                return this;
            }

            @Override
            public Editor putString(String key, String value) {
                return with(key, value);
            }

            @Override
            public Editor putStringSet(String key, Set<String> values) {
                return with(key, values);
            }

            @Override
            public Editor putInt(String key, int value) {
                return with(key, value);
            }

            @Override
            public Editor putLong(String key, long value) {
                return with(key, value);
            }

            @Override
            public Editor putFloat(String key, float value) {
                return with(key, value);
            }

            @Override
            public Editor putBoolean(String key, boolean value) {
                return with(key, value);
            }

            @Override
            public Editor remove(String key) {
                return with(key, null);
            }

            /** What is there goes first, wherever in the chain this is called. */
            @Override
            public Editor clear() {
                clear[0] = true;
                return this;
            }

            @Override
            public boolean commit() {
                if (clear[0]) kept.clear();
                next.forEach((key, value) -> {
                    if (value == null) kept.remove(key);
                    else kept.put(key, value);
                });
                return true;
            }

            @Override
            public void apply() {
                commit();
            }
        };
    }
}
