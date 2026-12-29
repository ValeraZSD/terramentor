/**
 * The settings rows this page may write through `PUT /api/settings/:key`.
 *
 * The server refuses every other name (server/settingsSchema.js, the rows it
 * lists as `client`), so a write to a key missing there would fail only at run
 * time, as a "Couldn't save" toast. Typing `api.setSetting` with this list
 * moves that failure to `tsc`; tools/settings-registry-gates.mjs keeps the two
 * lists equal (the server's `apiOnly` rows aside, which no screen writes).
 */
export const CLIENT_SETTING_KEYS = [
    // How the app looks
    'theme', 'theme_tint', 'theme_surfaces', 'accent_color',
    'app_icon_style', 'app_icon_bg', 'app_icon_radius', 'page_pattern', 'page_pattern_strength', 'page_pattern_size', 'page_pattern_spacing', 'page_pattern_colour', 'page_pattern_custom', 'page_pattern_photo',
    'ui_scale', 'ui_language', 'number_format', 'key_shortcuts',
    'motion', 'contrast', 'letter_spacing', 'word_spacing', 'line_spacing', 'reading_line',
    'read_aloud', 'speech_rate', 'card_audio_autoplay', 'confirm_answers', 'larger_ui',
    'sidebarWidth', 'detailPanelWidth',
    'atlas_color_mode', 'atlas_surface', 'atlas_viewer', 'creation_view', 'phone_nav_icons_only',
    'welcome_done', 'about_you_ask', 'ai_setup_dismissed', 'account_offer_dismissed', 'library_notice_dismissed', 'app_placement_notice_dismissed', 'activity_log_enabled',
    // What is taught, scheduled and measured
    'user_profile', 'remember_offers', 'mastery_gate_mode', 'mastery_threshold', 'mastery_check_pass', 'mastery_check_size', 'decay_days',
    'feed_focus_total', 'feed_focus_per_project', 'feed_due_per_day', 'feed_new_per_project', 'feed_recall_per_batch', 'feed_max_parts',
    'feed_practice', 'feed_widgets', 'feed_prepare_check', 'feed_prepare_cards', 'feed_draw_ahead',
    'creation_find_resources', 'creation_find_photos', 'lesson_reads_links', 'drill_time_scale', 'code_runner', 'forgive_spelling', 'visual_kinds_off', 'visual_tier', 'pdf_math_recovery', 'pdf_recovery_vision',
    // Which model answers
    'ai_enabled', 'ai_model', 'ai_openai_model', 'ai_reasoning_effort', 'ai_provider_sort', 'ai_provider_order',
    'pdf_recovery_vision_model', 'atlas_naming_model', 'ai_web_search',
    // Where requests go (only on the computer, or with the password)
    'ai_provider', 'ai_openai_base_url', 'ai_ollama_url', 'searxng_url', 'labs_screen_teacher', 'labs_screen_teacher_record', 'labs_screen_teacher_limit', 'labs_talk', 'labs_talk_limit',
] as const;

export type ClientSettingKey = typeof CLIENT_SETTING_KEYS[number];
