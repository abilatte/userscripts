    // ===== 5. 搜索、翻译、语言筛选、设置 UI =====
    const SettingsUIDict = {
        'zh': {
            "preview_mode": "封面预览",
            "preview_off": "关闭",
            "preview_inline": "封面内联",
            "preview_hover": "悬停弹窗",
            "preview_click": "点击大图",
            "hint_click": "点放大按钮预览，点封面打开详情。预览不记进度。",
            "hint_hover": "鼠标悬停时弹出大图。窄屏或触屏设备改用封面内联。",
            "hint_inline": "直接在封面上翻页，拖动底部进度条跳页。",
            "hint_off": "封面只保留原有链接。",
            "preview_close": "关闭预览",
            "preview_detail": "详情",
            "preview_read_current": "从当前预览页读",
            "preview_resume_page": "继续第 {page} 页",
            "desc_mirror": "主源不可用时会尝试备用词库。启动时每隔至少 24 小时重试主源，期间保留本地译名。",
            "title": "nHentai Pro 设置",
            "tab_browse": "浏览",
            "tab_reading": "阅读",
            "tab_blocklist": "黑名单",
            "tab_translate": "翻译",
            "tab_search": "搜索与筛选",
            "tab_data": "数据与调试",
            "grp_reading": "卷轴阅读器",
            "grp_browse": "浏览体验",
            "lbl_btn": "在网页显示设置按钮",
            "desc_btn": "在左侧导航栏添加齿轮图标",
            "desc_btn_forced_no_menu": "脚本管理器不提供菜单，网页设置按钮将始终显示",
            "lbl_pg": "显示页数",
            "desc_pg": "在封面图右上角显示总页数",
            "grp_hover_popup": "弹窗预览设置",
            "lbl_hover_popup_scale": "图片显示比例",
            "desc_hover_popup_scale": "设置桌面端弹窗预览的整体显示比例（百分比）",
            "lbl_hover_popup_position": "弹窗位置",
            "desc_hover_popup_position": "设置弹窗优先显示在封面上方、左侧、右侧或自动选择",
            "opt_hover_popup_auto": "自动",
            "opt_hover_popup_top": "上方居中",
            "opt_hover_popup_right": "封面右侧",
            "opt_hover_popup_left": "封面左侧",
            "lbl_reading_mode": "启用卷轴阅读模式",
            "reading_mode_auto_enter": "进入本子页面自动开启卷轴阅读",
            "reading_mode_auto_enter_desc": "打开作品详情页时自动进入卷轴阅读；关闭后留在详情页查看标签与评论",
            "desc_reading_mode": "在详情页显示阅读入口，以覆盖层方式连续阅读整本漫画",
            "lbl_reading_mode_width": "图片缩放",
            "lbl_reading_mode_gap": "页间距",
            "lbl_reading_mode_fit": "阅读模式适应方式",
            "desc_reading_mode_fit": "适应宽度：按缩放比例铺满宽度；适应高度：每页完整显示在一屏内",
            "opt_reading_fit_width": "适应宽度",
            "opt_reading_fit_height": "适应高度",
            "lbl_reading_mode_autoscroll_speed": "自动滚动速度",
            "desc_reading_mode_autoscroll_speed": "阅读模式中按 A 或点击“自动滚动”时的滚动速度",
            "reading_mode_display": "显示",
            "reading_mode_behavior": "行为",
            "reading_mode_background": "阅读背景",
            "reading_mode_corner": "常驻页码",
            "reading_mode_preload": "预加载页数",
            "reading_mode_concurrency": "加载并发",
            "reading_mode_step": "按键翻屏幅度",
            "reading_mode_dark": "深炭",
            "reading_mode_black": "纯黑",
            "reading_mode_warm": "暖暗",
            "reading_mode_gray": "柔灰",
            "reading_mode_auto": "自动",
            "reading_mode_pages": "页",
            "reading_mode_on": "开",
            "reading_mode_off": "关",
            "reading_mode_desc_background": "选择图片周围的底色",
            "reading_mode_desc_corner": "收起工具栏后在左下角显示当前页码",
            "reading_mode_desc_preload": "留空使用自动值，填 0 关闭预取",
            "reading_mode_desc_concurrency": "限制阅读器同时加载的图片数量",
            "reading_auto_preload": "自动 · 当前 {count} 页",
            "reading_auto_concurrency": "自动 · 当前 {count} 张",
            "reading_mode_desc_step": "适宽时每次按键滚动的屏幕比例",
            "reading_mode_tool_step_label": "翻屏",
            "reading_mode_tool_step_tip": "适宽模式下按键翻屏幅度",
            "reading_mode_tool_preload_label": "预加载",
            "reading_mode_tool_preload_tip": "设为 0 关闭预取",
            "lbl_infinite": "启用无限滚动",
            "desc_infinite": "滚动到底部时自动加载下一页列表",
            "lbl_blacklist_hide": "彻底屏蔽黑名单",
            "desc_blacklist_hide": "将站点黑名单漫画直接隐藏，不再保留半透明占位",
            "grp_translate": "翻译设置",
            "tag_alias_badge": "别名",
            "tag_alias_title": "个人标签别名",
            "tag_alias_hint": "每行填写「标签 = 别名」，最多 500 条，每个别名最多 64 个字符。别名单独保存，留空保存可清空。",
            "tag_alias_save": "保存别名",
            "tag_alias_unsaved": "别名尚未保存，点击下方保存或放弃草稿",
            "tag_alias_discard": "放弃草稿",
            "tag_alias_invalid": "第 {lines} 行格式有误，未保存。",
            "tag_alias_limit": "最多保存 500 条别名，请删减后再保存。",
            "tag_alias_saved": "已保存 {count} 条别名",
            "tag_alias_read_failed": "无法读取别名，请重新打开设置后重试。",
            "shortcuts_title": "快捷键总览",
            "shortcuts_global": "全局、搜索与列表",
            "shortcuts_search": "聚焦搜索框",
            "shortcuts_exclude": "排除标签（-tag）",
            "shortcuts_click": "点击联想或标签",
            "shortcuts_close": "逐层关闭弹窗",
            "shortcuts_reader": "滚动阅读器",
            "shortcuts_navigate": "翻页或滚动",
            "shortcuts_thumbnails": "缩略图导航",
            "shortcuts_bookmark": "添加或取消当前页书签",
            "shortcuts_back": "跳回跳转前的位置",
            "shortcuts_zoom": "放大、缩小或重置",
            "shortcuts_retry": "重试加载失败的页面",
            "shortcuts_exit": "逐层关闭面板或退出阅读器",
            "lbl_trans": "启用全站汉化",
            "lbl_mode": "翻译显示模式",
            "opt_append": "原文优先 (原文+译文)",
            "opt_replace": "译文优先 (译文+原文)",
            "opt_clean": "仅显示译文",
            "opt_original": "仅显示原文",
            "lbl_time_mode": "上传时间显示",
            "opt_time_relative": "仅相对时间",
            "opt_time_absolute": "仅绝对时间",
            "opt_time_combined": "相对时间 + 绝对时间",
            "grp_search": "搜索增强",
            "grp_filter": "筛选",
            "lbl_drop": "导航栏筛选菜单",
            "desc_drop": "在右上角显示语言快速筛选器",
            "lbl_def_lang": "默认显示的语言 (留空则全显)",
            "lbl_auto_db_update": "词库后台自动更新",
            "desc_auto_db_update": "定期在后台检查词库更新。关闭后仍可手动更新",
            "btn_update": "强制更新汉化数据库",
            "lbl_sugg": "搜索自动联想",
            "desc_sugg": "输入时显示汉化标签建议",
            "lbl_sugg_mode": "联想兼容模式",
            "desc_sugg_mode": "控制 nHentai Pro 联想与官方搜索联想的协作方式",
            "opt_sugg_auto": "自动兼容",
            "opt_sugg_helper": "强制助手联想",
            "opt_sugg_off": "关闭助手联想",
            "search_site_blacklist_section": "站点标签屏蔽",
            "blocklist_tab_title": "单本黑名单",
            "blocklist_blur_covers": "模糊封面",
            "blocklist_search_placeholder": "搜索标题或 ID",
            "blocklist_sort_recent": "最近拉黑",
            "blocklist_sort_title": "按标题",
            "blocklist_multiselect": "多选",
            "blocklist_select_page": "全选本页",
            "blocklist_clear_selection": "取消选择",
            "blocklist_restore_selected": "恢复所选 ({count})",
            "blocklist_more_actions": "更多操作",
            "blocklist_reveal_toggle": "临时显示已拉黑",
            "blocklist_export": "导出 JSON",
            "blocklist_import": "合并导入",
            "blocklist_clear_all": "清空全部",
            "blocklist_immediate_hint": "恢复和导入会立即生效",
            "blocklist_restore": "恢复",
            "blocklist_detail": "详情 ↗",
            "blocklist_no_cover": "暂无封面",
            "blocklist_empty": "还没有拉黑任何作品",
            "blocklist_empty_search": "没有匹配的作品",
            "blocklist_read_error": "读取失败，请重试",
            "blocklist_retry": "重试",
            "blocklist_clear_confirm_title": "确定恢复全部 {count} 本作品？",
            "blocklist_clear_confirm_desc": "包括当前搜索结果之外的作品，此操作无法撤销。",
            "blocklist_clear_confirm_btn": "确认清空 {count} 本",
            "blocklist_prev_page": "上一页",
            "blocklist_next_page": "下一页",
            "blocklist_page_status": "{page} / {total}",
            "blocklist_restored_toast": "已恢复 {count} 本作品",
            "blocklist_cleared_toast": "已从黑名单恢复 {count} 本作品",
            "blocklist_import_success": "已合并导入 {count} 条黑名单记录",
            "blocklist_import_failed": "黑名单导入失败，请检查 JSON 格式",
            "blocklist_write_failed": "黑名单保存失败，请稍后重试",
            "blocklist_export_failed": "读取失败，无法导出黑名单",
            "blocklist_sync_local": "本地保存",
            "blocklist_sync_configure": "配置云同步",
            "lbl_dev_panel": "开发者诊断面板",
            "desc_dev_panel": "显示请求、预取与无限滚动实时指标",
            "lbl_meta_cache": "本地缓存画廊信息",
            "desc_meta_cache": "把页数、标签等画廊信息缓存在浏览器本地 7 天，减少重复请求和限流；关闭时会清空已缓存的数据",
            "lbl_qt": "搜索栏快捷标签",
            "lbl_qt_sel": "选择要显示的快捷按钮:",
            "lbl_quick_blacklist": "详情页快捷屏蔽",
            "desc_quick_blacklist_ready": "影响账号内所有包含该标签的作品，操作前请核对范围",
            "desc_quick_blacklist_login_required": "未登录时不显示快捷屏蔽按钮，请先登录 nhentai 账号",
            "lbl_blacklist_filter_tools": "黑名单页类型筛选",
            "desc_blacklist_filter_tools": "在账号设置黑名单页显示独立的类型筛选条，并支持数量徽标",
            "quick_blacklist_add": "账号屏蔽此标签",
            "quick_blacklist_confirm": "要在账号中屏蔽「{tag}」吗？所有包含此标签的作品都会受影响。只想隐藏当前作品，请取消后点击「只隐藏这本」。",
            "quick_blacklist_remove": "取消账号标签屏蔽",
            "quick_blacklist_added": "已屏蔽「{tag}」",
            "quick_blacklist_removed": "已取消屏蔽「{tag}」",
            "quick_blacklist_undo": "撤销",
            "quick_blacklist_error": "快捷屏蔽操作失败，请检查网络后重试",
            "quick_blacklist_auth": "无法更改黑名单，请重新登录或检查 API Key 权限",
            "quick_blacklist_limited": "黑名单请求过于频繁，请稍后重试",
            "unfavorite": "取消收藏",
            "unfavorite_auth": "无法取消收藏，请重新登录或检查 API Key 权限",
            "unfavorite_limited": "取消收藏请求过于频繁，请稍后重试",
            "unfavorite_error": "取消收藏失败，请检查网络后重试",
            "cache_clear_failed": "未能清空画廊缓存，请关闭其他标签页后重试",
            "blacklist_filter_all": "全部",
            "blacklist_filter_tag": "标签",
            "blacklist_filter_artist": "作者",
            "blacklist_filter_character": "角色",
            "blacklist_filter_parody": "原作",
            "blacklist_filter_group": "社团",
            "blacklist_filter_language": "语言",
            "blacklist_filter_category": "分类",
            "blacklist_filter_empty": "当前筛选下没有黑名单标签",
            "grp_data": "数据与调试",
            "gh_sync_title": "GitHub 云同步",
            "gh_sync_notice": "仅支持私有仓库。同步内容会保存在 Git 提交历史中。",
            "gh_sync_repo": "仓库",
            "gh_sync_token": "GitHub Token",
            "gh_sync_token_placeholder": "输入新令牌",
            "gh_sync_configured": "已配置",
            "gh_sync_unconfigured": "未配置",
            "gh_sync_read_failed": "读取失败",
            "gh_sync_token_save": "保存令牌",
            "gh_sync_token_clear": "清除",
            "gh_sync_token_saved": "令牌已保存",
            "gh_sync_token_cleared": "令牌已清除",
            "gh_sync_test": "测试连接",
            "gh_sync_testing": "正在测试…",
            "gh_sync_connected": "已连接到私有仓库",
            "gh_sync_scope": "同步内容",
            "gh_sync_scope_blocklist": "单本黑名单",
            "gh_sync_scope_reading": "阅读进度与稍后阅读",
            "gh_sync_scope_bookmarks": "页书签",
            "gh_sync_scope_aliases": "标签别名",
            "gh_sync_scope_searches": "已保存的搜索",
            "gh_sync_paths": "文件路径",
            "gh_sync_blocklist_path": "黑名单",
            "gh_sync_profile_path": "个人数据",
            "gh_sync_save": "保存同步设置",
            "gh_sync_saved": "同步设置已保存",
            "gh_sync_dirty": "请先保存同步设置",
            "gh_sync_token_dirty": "请先保存新令牌或清空输入框",
            "gh_sync_now": "立即同步",
            "gh_sync_off": "云同步已关闭",
            "gh_sync_no_scope": "请选择同步内容",
            "gh_sync_ready": "尚未同步",
            "gh_sync_busy": "正在同步…",
            "gh_sync_pending": "有改动等待上传",
            "gh_sync_synced": "已同步 · {time}",
            "gh_sync_unavailable": "云同步暂不可用",
            "gh_sync_error_NOT_PRIVATE": "无法确认私有仓库，已停止同步",
            "gh_sync_error_401": "令牌无效或已过期",
            "gh_sync_error_403": "权限不足或访问频率受限",
            "gh_sync_error_404": "仓库不存在或无权访问",
            "gh_sync_error_REMOTE_MISSING": "原同步文件已不存在，已停止写入",
            "gh_sync_error_409": "其他设备正在修改，请稍后重试",
            "gh_sync_error_422": "文件路径或提交参数无效",
            "gh_sync_error_INVALID_REMOTE": "云端文件格式异常，未覆盖数据",
            "gh_sync_error_CAPACITY_EXCEEDED": "数据超出容量限制，已停止同步",
            "gh_sync_error_SECRET_LEAK_BLOCKED": "检测到敏感信息，已阻止上传",
            "gh_sync_error_INVALID_CONFIG": "同步设置无效，请检查仓库和文件路径",
            "gh_sync_error_NO_TOKEN": "请先保存 GitHub 令牌",
            "gh_sync_error_NETWORK": "无法连接 GitHub",
            "gh_sync_error_TIMEOUT": "连接 GitHub 超时",
            "gh_sync_error_STORAGE": "本地存储失败，待同步改动已保留",
            "gh_sync_error_unknown": "同步失败，请重试",
            "grp_api_key": "API Key",
            "lbl_api_key": "可选 API Key",
            "desc_api_key": "已保存的 API Key 不会回填或明文展示，仅用于本站 /api/v2/* 请求",
            "ph_api_key": "输入 API Key",
            "btn_api_key_save": "保存 API Key",
            "btn_api_key_clear": "清除",
            "btn_api_key_test": "测试",
            "storage_write_failed": "保存失败，请检查脚本管理器存储后重试。",
            "api_key_saved": "API Key 已保存",
            "api_key_cleared": "API Key 已清除",
            "api_key_empty": "请先输入或保存 API Key",
            "api_key_testing": "测试中...",
            "api_key_test_success": "测试成功",
            "api_key_test_failure": "测试失败",
            "api_key_configured": "已配置",
            "api_key_not_configured": "未配置",
            "btn_cancel": "取消",
            "btn_save": "保存设置",
            "btn_save_reload": "保存并刷新",
            "confirm_update": "确定要从 EhTagTranslation 重新下载汉化词库吗？将直接拉取社区维护的最新数据。",
            "btn_confirm_again": "再次点击确认",
            "grp_backup": "备份与重置",
            "desc_backup": "备份包含常规设置（含暂停记录和隐藏封面），不含 API Key、GitHub 令牌和云同步设置。导入时按文件覆盖对应设置，合并阅读进度、页书签与备注、阅读摘要、稍后阅读、单本黑名单、偏好标签、筛选方案、个人标签别名和常用搜索。筛选方案、别名和常用搜索优先保留本地条目，分别最多 20、500 和 30 条。",
            "btn_export": "导出设置",
            "btn_import": "导入设置",
            "btn_reset": "恢复默认",
            "confirm_reset": "恢复默认设置并刷新页面。保留界面语言、API Key、GitHub 令牌、云同步设置、阅读记录及独立保存的列表。",
            "msg_export_done": "已导出设置文件",
            "msg_export_failed": "导出失败，请检查脚本管理器存储后重试。",
            "msg_import_invalid": "导入失败：不是有效的 nHentai Pro 设置文件",
            "msg_import_incomplete": "部分数据未能导入。已保存的更改会保留，请检查脚本管理器存储后重新导入。",
            "menu_force_update": "强制更新汉化数据库",
            "menu_toggle_settings_button": "显示/隐藏网页设置按钮",
            "menu_open_settings": "打开助手设置",
            "qt_parodies": "原作",
            "qt_characters": "角色",
            "qt_tags": "标签",
            "qt_artists": "作者",
            "qt_groups": "社团",
            "qt_languages": "语言",
            "qt_pages": "页数",
            "qt_exclude": "⊖ 排除",
            "qt_exclude_hint": "下次选择联想词或快捷标签时排除该词，页数除外",
            "qt_saved": "★ 常用",
            "qt_more": "更多",
            "saved_searches": "常用检索组合",
            "saved_search_name": "组合名称（可选）",
            "saved_search_add": "保存当前搜索",
            "saved_search_empty": "还没有常用组合",
            "saved_search_no_query": "请先在搜索框输入检索词",
            "saved_search_full": "最多保存 30 条，请先删除一条组合",
            "saved_search_delete": "删除「{name}」",
            "saved_search_read_failed": "无法读取常用组合，请检查脚本管理器存储",
            "lang_all": "全部语言",
            "btn_settings": "设置",
            "library_nav": "阅读记录",
            "library_title": "阅读中心",
            "library_action_start": "开始阅读",
            "library_action_continue": "继续阅读",
            "library_action_reopen": "打开阅读器",
            "library_action_detail": "作品详情",
            "library_bookmarks_count": "页书签 · {count}",
            "library_continue": "继续阅读",
            "library_later": "稍后阅读",
            "library_finished": "已读完",
            "library_bookmarks": "页书签",
            "library_bookmark_note": "编辑备注",
            "library_bookmark_changed": "书签已变更或无法保存，请核对后再试",
            "library_bookmark_search": "搜索作品、ID 或书签备注",
            "library_search": "搜索标题或作品 ID",
            "library_pause": "暂停记录",
            "library_resume": "恢复记录",
            "library_paused": "已暂停保存阅读摘要，阅读器仍会保存页码。",
            "library_hide": "隐藏封面",
            "library_show": "显示封面",
            "library_clear": "清空记录",
            "library_current": "当前页签 · {tab}（{count}）",
            "library_all": "全部记录",
            "library_confirm_progress": "清空此页签的所有阅读进度？稍后阅读标记会保留。",
            "library_confirm_later": "移除全部稍后阅读标记？阅读进度会保留。",
            "library_confirm_all": "永久删除所有阅读进度、摘要和稍后阅读标记？",
            "library_confirm": "确认清空",
            "library_remove": "删除此作品的进度和记录",
            "library_unmark": "移出稍后阅读",
            "library_added": "已加入稍后阅读",
            "library_removed": "已移出稍后阅读",
            "library_empty": "此页签还没有记录",
            "library_no_match": "此页签没有匹配的作品",
            "library_not_started": "未开始",
            "library_no_time": "时间未知",
            "library_read_failed": "读取记录失败，请检查脚本存储后重试。",
            "gallery_block_added": "已拉黑 #{id}",
            "gallery_block": "只隐藏这本",
            "gallery_block_restore": "已拉黑 · 恢复",
            "gallery_unblock": "已拉黑（取消）",
            "gallery_block_search": "搜索标题或 ID",
            "gallery_block_sort": "排序",
            "gallery_block_time": "最近拉黑",
            "gallery_block_title": "按标题",
            "gallery_block_clear": "清空",
            "gallery_block_confirm": "确定清空单本黑名单？",
            "gallery_block_export": "导出",
            "gallery_block_import": "合并导入",
            "gallery_block_merged": "已合并 {n} 本",
            "gallery_block_import_error": "导入失败，请检查文件和存储。",
            "gallery_block_bulk": "恢复所选 ({n})",
            "gallery_block_list": "单本黑名单",
            "gallery_restore": "恢复",
            "gallery_block_more": "显示更多",
            "gallery_block_empty": "没有符合条件的作品",
            "gallery_preferred": "偏好标签",
            "gallery_resolving_tags": "正在解析偏好标签 ID…",
            "gallery_unresolved_tags": "部分关键词未匹配到站内标签 ID，仅按标题或已加载标签匹配。",
            "gallery_later_error": "无法读取稍后阅读列表",
            "gallery_filter_count": "已加载 {total} 本 · 显示 {shown} 本（已拉黑 {blocked} 本）",
            "gallery_filter_summary": "已加载 {total} 本 · 显示 {shown} 本",
            "gallery_filter": "筛选",
            "gallery_block_manage": "管理拉黑",
            "gallery_filter_clear": "清除",
            "gallery_reveal_count": "可临时显示 {count} 本",
            "gallery_reset_once": "清除本次筛选",
            "reason_site": "账号标签",
            "reason_lang": "语言",
            "reason_local": "单本隐藏",
            "hidden_elsewhere": "另有 {n} 本被其他规则隐藏",
            "hidden_total": "隐藏了 {n} 本，查看原因",
            "reason_once": "（每本只计首个原因）",
            "filter_more": "还有后续页面",
            "filter_end": "当前列表已到底",
            "filter_checked": "已检查 {n} 本，没有匹配项",
            "filter_retry": "重试",
            "filter_next": "再查一页",
            "gallery_manage_blocklist": "管理黑名单",
            "gallery_clear_filters": "清除筛选",
            "gallery_unread": "未读",
            "gallery_reading": "阅读中",
            "gallery_status": "阅读状态",
            "gallery_pages": "页数下限",
            "gallery_any": "不限",
            "gallery_custom": "自定义",
            "gallery_later": "稍后阅读",
            "gallery_quick_block": "快速拉黑模式",
            "gallery_keywords": "用逗号分隔关键词",
            "gallery_only_preferred": "仅看命中",
            "gallery_local_note": "仅筛选已加载的数据，页数或标签未知时保留显示。",
            "gallery_hide_again": "恢复隐藏",
            "gallery_reveal": "临时显示",
            "reading_mode_thumbnails": "缩略图",
            "reading_mode_bookmark": "当前页书签（B）",
            "reading_mode_bookmark_added": "已收藏第 {page} 页",
            "reading_mode_bookmark_removed": "已取消第 {page} 页书签",
            "reading_mode_bookmark_limit": "每本最多添加 {count} 个书签",
            "reading_mode_bookmarked": "已加书签",
            "reading_mode_thumb_all": "全部",
            "reading_mode_thumb_bookmarked": "★ 书签 ({count})",
            "reading_mode_thumb_failed": "⚠ 失败 ({count})",
            "reading_mode_thumb_no_bookmarks": "还没有书签",
            "reading_mode_thumb_no_failures": "没有加载失败的页面",
            "reading_mode_jump_back": "返回第 {page} 页",
            "reading_mode_thumbnail_error": "第 {page} 页原图加载失败",
            "favorite_auth": "登录已失效，请重新登录或检查 API Key",
            "favorite_forbidden": "没有收藏权限，请检查账号或 API Key 权限",
            "favorite_limited": "收藏请求过于频繁，请稍后重试",
            "favorite_timeout": "收藏请求超时，请重新查询状态",
            "favorite_error": "无法确认收藏状态，请检查网络后重新查询",
            "favorite_remove": "取消收藏",
            "favorite_add": "收藏",
            "favorite_login": "登录后可收藏",
            "favorite_pending": "正在更新收藏状态",
            "favorite_unknown": "收藏状态未知，点击查询",
            "explore_search": "组合搜索",
            "explore_submit": "搜索",
            "explore_clear": "清空",
            "explore_exit": "退出",
            "explore_count": "已选 {include} 项 · 排除 {exclude} 项",
            "explore_hide_read": "隐藏已读",
            "explore_highlight_artist": "高亮同作者",
            "explore_same_artist": "同作者",
            "preview_later_remove": "移出稍后阅读",
            "preview_later_add": "稍后阅读",
            "preview_later_error": "无法更新稍后阅读，请重试",
            "preview_block": "只隐藏这本",
            "preview_block_error": "屏蔽失败，请重试",
            "lbl_all_lang": "全部语言",
            "lang_cn": "中文",
            "lang_en": "英文",
            "lang_jp": "日文",
            "loading_index": "正在后台准备索引...",
            "preview_tags": "标签",
            "preview_loading": "加载中...",
            "preview_no_tags": "暂无标签",
            "preview_page_prefix": "页 ",
            "preview_group_artists": "作者",
            "preview_group_parodies": "原作",
            "preview_group_characters": "角色",
            "preview_group_tags": "标签",
            "reading_mode_enter": "卷轴阅读",
            "reading_mode_continue": "继续阅读",
            "reading_mode_retry": "加载失败，点击重试",
            "reading_mode_page_number": "第 {page} 页",
            "reading_mode_failed_count": "{count} 页失败",
            "reading_mode_locate": "定位",
            "reading_mode_retry_page": "重试",
            "reading_mode_retry_all": "全部重试",
            "reading_mode_cancel_retry": "取消重试",
            "reading_mode_dismiss": "关闭",
            "reading_mode_finished": "已读完",
            "reading_mode_back_list": "返回列表",
            "reading_mode_detail": "作品详情",
            "reading_mode_restart": "从头再读",
            "reading_mode_close": "退出阅读",
            "reading_mode_short_close": "退出",
            "reading_mode_short_width": "适宽",
            "reading_mode_short_height": "适高",
            "reading_mode_short_fullscreen": "全屏",
            "reading_mode_prev": "上一页",
            "reading_mode_next": "下一页",
            "reading_mode_adjust": "调整",
            "reading_mode_open_failed": "阅读模式加载失败，请稍后重试",
            "reading_mode_tool_scale_label": "缩放",
            "reading_mode_tool_gap_label": "间距",
            "reading_mode_tool_scale_tip": "可直接输入百分比，或按住 Ctrl 使用滚轮实时缩放",
            "reading_mode_tool_gap_tip": "可直接输入图片间距（像素）",
            "reading_mode_tool_page_label": "页码",
            "reading_mode_tool_page_tip": "输入页码后按回车跳转",
            "reading_mode_tool_speed_label": "滚速",
            "reading_mode_tool_speed_tip": "自动滚动速度（像素/秒）",
            "reading_mode_fit_width": "适应宽度",
            "reading_mode_fit_height": "适应高度",
            "reading_mode_fit_tip": "切换适应宽度 / 适应高度",
            "reading_mode_autoscroll": "自动滚动",
            "reading_mode_autoscroll_tip": "自动滚动（A）；点击画面或再按一次停止",
            "reading_mode_fullscreen": "全屏",
            "reading_mode_fullscreen_tip": "全屏（F）",
            "reading_mode_fullscreen_failed": "浏览器拒绝了全屏请求",
            "reading_progress_finished": "已读完",
            "infinite_ready": "点击或向下滚动加载下一页",
            "infinite_limited": "请求过于频繁（429），请等待 {seconds} 秒",
            "infinite_auth": "登录或 API Key 权限失效，检查后点击重试",
            "infinite_sync": "正在同步分页状态...",
            "infinite_loading": "正在加载下一页...",
            "infinite_done": "已加载全部页面",
            "infinite_bad_request": "站点拒绝了分页参数（400），请调整搜索或排序条件后重试",
            "infinite_error": "网络或服务器异常，稍后自动重试",
            "infinite_error_manual": "下一页连续加载失败，点击此处重试",
            "infinite_paused_empty": "连续 {count} 页没有符合筛选的内容，点击此处继续加载",
            "infinite_page_marker": "第 {page} 页",
            "db_status_downloading": "正在下载汉化词库...",
            "db_status_checking": "正在检查词库更新...",
            "db_status_latest": "词库已是最新",
            "db_status_fallback": "主源失败，尝试备用词库...",
            "db_status_done": "更新完成!",
            "db_status_done_fallback": "更新完成（备用源）",
            "db_status_failed_local": "更新失败，继续使用本地词库",
            "db_status_failed": "更新失败"
        },
        'en': {
            "preview_mode": "Cover preview",
            "preview_off": "Off",
            "preview_inline": "Inline",
            "preview_hover": "Hover",
            "preview_click": "Lightbox",
            "hint_click": "Click the zoom button to preview; click the cover for details. Preview does not save progress.",
            "hint_hover": "Hover to enlarge. Narrow screens and touch devices use inline previews.",
            "hint_inline": "Page through the cover or drag its seek bar.",
            "hint_off": "Keep the original cover link only.",
            "preview_close": "Close preview",
            "preview_detail": "Details",
            "preview_read_current": "Read from this page",
            "preview_resume_page": "Resume at page {page}",
            "desc_mirror": "If the primary database is unavailable, a mirror is tried. The script checks the primary again on a later launch (at most daily) and keeps local translations.",
            "title": "nHentai Pro Settings",
            "tab_browse": "Browse",
            "tab_reading": "Reading",
            "tab_blocklist": "Blocklist",
            "tab_translate": "Translate",
            "tab_search": "Search",
            "tab_data": "Data",
            "grp_reading": "Scroll reader",
            "grp_browse": "Browsing",
            "lbl_btn": "Show Settings Button",
            "desc_btn": "Show a gear icon in the left navigation menu",
            "desc_btn_forced_no_menu": "The settings button stays visible because your userscript manager has no menu",
            "lbl_pg": "Show Page Numbers",
            "desc_pg": "Show page count on cover",
            "grp_hover_popup": "Popup Preview Settings",
            "lbl_hover_popup_scale": "Image Scale",
            "desc_hover_popup_scale": "Set the overall desktop popup preview display scale in percent",
            "lbl_hover_popup_position": "Popup Position",
            "desc_hover_popup_position": "Prefer showing the popup above, left, right, or let it choose automatically",
            "opt_hover_popup_auto": "Auto",
            "opt_hover_popup_top": "Top Center",
            "opt_hover_popup_right": "Right Side",
            "opt_hover_popup_left": "Left Side",
            "lbl_reading_mode": "Enable Scroll Reader",
            "reading_mode_auto_enter": "Auto-open scroll reader on gallery pages",
            "reading_mode_auto_enter_desc": "Automatically launch scroll reader on gallery detail pages; closing it returns you to the detail page",
            "desc_reading_mode": "Show a reading entry on gallery detail pages and open a continuous scroll reader overlay",
            "lbl_reading_mode_width": "Image scale",
            "lbl_reading_mode_gap": "Page gap",
            "lbl_reading_mode_fit": "Reader fit mode",
            "desc_reading_mode_fit": "Fit width: fill the width at the chosen scale. Fit height: show each page fully within one screen",
            "opt_reading_fit_width": "Fit width",
            "opt_reading_fit_height": "Fit height",
            "lbl_reading_mode_autoscroll_speed": "Auto-scroll speed",
            "desc_reading_mode_autoscroll_speed": "Scroll speed used when you press A or click Auto scroll in the reader",
            "reading_mode_display": "Display",
            "reading_mode_behavior": "Behavior",
            "reading_mode_background": "Background",
            "reading_mode_corner": "Page badge",
            "reading_mode_preload": "Preload",
            "reading_mode_concurrency": "Parallel loads",
            "reading_mode_step": "Keyboard scroll",
            "reading_mode_dark": "Dark",
            "reading_mode_black": "Black",
            "reading_mode_warm": "Warm",
            "reading_mode_gray": "Gray",
            "reading_mode_auto": "Auto",
            "reading_mode_pages": "pages",
            "reading_mode_on": "On",
            "reading_mode_off": "Off",
            "reading_mode_desc_background": "Choose the color around the pages",
            "reading_mode_desc_corner": "Show the page number when the toolbar is hidden",
            "reading_mode_desc_preload": "Leave blank for auto. Use 0 to disable preloading",
            "reading_mode_desc_concurrency": "Limit how many images the reader loads at once",
            "reading_auto_preload": "Auto · {count} pages",
            "reading_auto_concurrency": "Auto · {count} images",
            "reading_mode_desc_step": "Percentage of the viewport per keypress in fit width mode",
            "reading_mode_tool_step_label": "Scroll",
            "reading_mode_tool_step_tip": "Keyboard scroll in fit width mode",
            "reading_mode_tool_preload_label": "Preload",
            "reading_mode_tool_preload_tip": "Set to 0 to disable preloading",
            "lbl_infinite": "Enable Infinite Scroll",
            "desc_infinite": "Automatically load the next list page at the bottom",
            "lbl_blacklist_hide": "Hide blacklisted galleries",
            "desc_blacklist_hide": "Completely hide blacklisted galleries instead of leaving dimmed placeholders",
            "grp_translate": "Translation",
            "tag_alias_badge": "Alias",
            "tag_alias_title": "Custom Tag Aliases",
            "tag_alias_hint": "Enter one tag = alias per line, up to 500 entries and 64 characters per alias. Save aliases separately. Save an empty list to clear them.",
            "tag_alias_save": "Save aliases",
            "tag_alias_unsaved": "Unsaved alias edits — save below or discard draft",
            "tag_alias_discard": "Discard draft",
            "tag_alias_invalid": "Invalid lines ({lines}). No changes saved.",
            "tag_alias_limit": "Limit of 500 aliases. Remove some entries and try again.",
            "tag_alias_saved": "Aliases saved ({count})",
            "tag_alias_read_failed": "Could not load aliases. Reopen Settings to try again.",
            "shortcuts_title": "Keyboard shortcuts",
            "shortcuts_global": "Global, search and lists",
            "shortcuts_search": "Focus the search box",
            "shortcuts_exclude": "Exclude a tag (-tag)",
            "shortcuts_click": "Click a suggestion or tag",
            "shortcuts_close": "Close the topmost dialog",
            "shortcuts_reader": "Scroll reader",
            "shortcuts_navigate": "Turn pages or scroll",
            "shortcuts_thumbnails": "Thumbnail navigation",
            "shortcuts_bookmark": "Toggle bookmark for this page",
            "shortcuts_back": "Return to the previous position",
            "shortcuts_zoom": "Zoom in, zoom out or reset",
            "shortcuts_retry": "Retry failed pages",
            "shortcuts_exit": "Close the top panel or exit the reader",
            "lbl_trans": "Enable Site Translation",
            "lbl_mode": "Display Mode",
            "opt_append": "Original Priority",
            "opt_replace": "Translated Priority",
            "opt_clean": "Translated Only",
            "opt_original": "Original Only",
            "lbl_time_mode": "Upload Time Display",
            "opt_time_relative": "Relative Only",
            "opt_time_absolute": "Absolute Only",
            "opt_time_combined": "Relative + Absolute",
            "grp_search": "Search",
            "grp_filter": "Filter",
            "lbl_drop": "Navbar Filter Menu",
            "desc_drop": "Show language filter in top-right",
            "lbl_def_lang": "Default Languages (Empty=All)",
            "lbl_auto_db_update": "Automatic translation database updates",
            "desc_auto_db_update": "Check for updates periodically in the background. You can still update manually when this is off",
            "btn_update": "Redownload translation database",
            "lbl_sugg": "Search Suggestions",
            "desc_sugg": "Show translated tags while typing",
            "lbl_sugg_mode": "Suggestion Compatibility",
            "desc_sugg_mode": "Control how nHentai Pro suggestions work with the official search autocomplete",
            "opt_sugg_auto": "Automatic",
            "opt_sugg_helper": "Use nHentai Pro suggestions only",
            "opt_sugg_off": "Disable Helper Suggestions",
            "search_site_blacklist_section": "Site tag blacklist",
            "blocklist_tab_title": "Blocked galleries",
            "blocklist_blur_covers": "Blur covers",
            "blocklist_search_placeholder": "Search title or ID",
            "blocklist_sort_recent": "Recently blocked",
            "blocklist_sort_title": "By title",
            "blocklist_multiselect": "Select",
            "blocklist_select_page": "Select page",
            "blocklist_clear_selection": "Clear selection",
            "blocklist_restore_selected": "Restore selected ({count})",
            "blocklist_more_actions": "More",
            "blocklist_reveal_toggle": "Temporarily reveal blocked",
            "blocklist_export": "Export JSON",
            "blocklist_import": "Merge import",
            "blocklist_clear_all": "Clear all",
            "blocklist_immediate_hint": "Restores and imports take effect immediately",
            "blocklist_restore": "Restore",
            "blocklist_detail": "Details ↗",
            "blocklist_no_cover": "No cover",
            "blocklist_empty": "No blocked galleries yet",
            "blocklist_empty_search": "No matching galleries",
            "blocklist_read_error": "Failed to read blocklist, please retry",
            "blocklist_retry": "Retry",
            "blocklist_clear_confirm_title": "Restore all {count} blocked galleries?",
            "blocklist_clear_confirm_desc": "Includes items outside the current search. This cannot be undone.",
            "blocklist_clear_confirm_btn": "Confirm clear {count}",
            "blocklist_prev_page": "Prev",
            "blocklist_next_page": "Next",
            "blocklist_page_status": "{page} / {total}",
            "blocklist_restored_toast": "Restored {count} galleries",
            "blocklist_cleared_toast": "Removed {count} from the blocklist",
            "blocklist_import_success": "Merged {count} blocked entries",
            "blocklist_import_failed": "Failed to import blocklist JSON",
            "blocklist_write_failed": "Failed to save blocklist",
            "blocklist_export_failed": "Read error, cannot export blocklist",
            "blocklist_sync_local": "Saved locally",
            "blocklist_sync_configure": "Set up cloud sync",
            "lbl_dev_panel": "Developer Diagnostics",
            "desc_dev_panel": "Show request, prefetch, and infinite scroll metrics",
            "lbl_meta_cache": "Cache gallery info locally",
            "desc_meta_cache": "Keep page counts, tags and other gallery info in this browser for 7 days to cut repeat requests and rate limits. Turning it off clears the cached data",
            "lbl_qt": "Search Bar Quick Tags",
            "lbl_qt_sel": "Visible Quick Tags:",
            "lbl_quick_blacklist": "Quick blacklist actions",
            "desc_quick_blacklist_ready": "When signed in, you can add tags to your blacklist or remove them directly on gallery pages",
            "desc_quick_blacklist_login_required": "Quick blacklist is hidden while signed out. Please sign in to use it",
            "lbl_blacklist_filter_tools": "Blacklist Type Filter",
            "desc_blacklist_filter_tools": "Show a standalone type filter with counts on the account blacklist page",
            "quick_blacklist_add": "Block this tag for my account",
            "quick_blacklist_confirm": "Block “{tag}” for your account? This affects every gallery with this tag. To hide just this one, cancel and use Hide this gallery.",
            "quick_blacklist_remove": "Unblock this account tag",
            "quick_blacklist_added": "Blocked “{tag}”",
            "quick_blacklist_removed": "Unblocked “{tag}”",
            "quick_blacklist_undo": "Undo",
            "quick_blacklist_error": "Could not change the blacklist. Check your connection and try again.",
            "quick_blacklist_auth": "Cannot change the blacklist. Sign in again or check API Key permissions.",
            "quick_blacklist_limited": "Too many blacklist requests. Please try again later.",
            "unfavorite": "Remove from favorites",
            "unfavorite_auth": "Cannot remove favorite. Sign in again or check API Key permissions.",
            "unfavorite_limited": "Too many favorite requests. Please try again later.",
            "unfavorite_error": "Could not remove favorite. Check your connection and try again.",
            "cache_clear_failed": "Could not clear the gallery cache. Close other tabs and try again.",
            "blacklist_filter_all": "All",
            "blacklist_filter_tag": "Tag",
            "blacklist_filter_artist": "Artist",
            "blacklist_filter_character": "Character",
            "blacklist_filter_parody": "Parody",
            "blacklist_filter_group": "Group",
            "blacklist_filter_language": "Language",
            "blacklist_filter_category": "Category",
            "blacklist_filter_empty": "No blacklisted tags in this filter",
            "grp_data": "Data & Debug",
            "gh_sync_title": "GitHub Cloud Sync",
            "gh_sync_notice": "Private repositories only. Synced data is kept in Git commit history.",
            "gh_sync_repo": "Repository",
            "gh_sync_token": "GitHub Token",
            "gh_sync_token_placeholder": "Enter a new token",
            "gh_sync_configured": "Configured",
            "gh_sync_unconfigured": "Not configured",
            "gh_sync_read_failed": "Read failed",
            "gh_sync_token_save": "Save token",
            "gh_sync_token_clear": "Clear",
            "gh_sync_token_saved": "Token saved",
            "gh_sync_token_cleared": "Token cleared",
            "gh_sync_test": "Test connection",
            "gh_sync_testing": "Testing…",
            "gh_sync_connected": "Connected to private repository",
            "gh_sync_scope": "Sync scope",
            "gh_sync_scope_blocklist": "Blocked galleries",
            "gh_sync_scope_reading": "Reading progress and Read Later",
            "gh_sync_scope_bookmarks": "Page bookmarks",
            "gh_sync_scope_aliases": "Tag aliases",
            "gh_sync_scope_searches": "Saved searches",
            "gh_sync_paths": "File paths",
            "gh_sync_blocklist_path": "Blocklist",
            "gh_sync_profile_path": "Personal data",
            "gh_sync_save": "Save sync settings",
            "gh_sync_saved": "Sync settings saved",
            "gh_sync_dirty": "Save sync settings first",
            "gh_sync_token_dirty": "Save the new token or empty the input first.",
            "gh_sync_now": "Sync now",
            "gh_sync_off": "Cloud sync is off",
            "gh_sync_no_scope": "Choose what to sync",
            "gh_sync_ready": "Not synced yet",
            "gh_sync_busy": "Syncing…",
            "gh_sync_pending": "Changes pending upload",
            "gh_sync_synced": "Synced · {time}",
            "gh_sync_unavailable": "Cloud sync unavailable",
            "gh_sync_error_NOT_PRIVATE": "Private repository required. Sync stopped.",
            "gh_sync_error_401": "Token invalid or expired.",
            "gh_sync_error_403": "Insufficient permissions or rate limit exceeded.",
            "gh_sync_error_404": "Repository missing or inaccessible.",
            "gh_sync_error_REMOTE_MISSING": "Sync file missing. Upload stopped.",
            "gh_sync_error_409": "Another device is editing. Try again later.",
            "gh_sync_error_422": "Invalid file path or commit parameters.",
            "gh_sync_error_INVALID_REMOTE": "Invalid remote file. Data was not overwritten.",
            "gh_sync_error_CAPACITY_EXCEEDED": "Capacity exceeded. Sync stopped.",
            "gh_sync_error_SECRET_LEAK_BLOCKED": "Sensitive data detected. Upload blocked.",
            "gh_sync_error_INVALID_CONFIG": "Invalid sync settings. Check the repository and file paths.",
            "gh_sync_error_NO_TOKEN": "Save a GitHub token first.",
            "gh_sync_error_NETWORK": "Cannot connect to GitHub.",
            "gh_sync_error_TIMEOUT": "GitHub request timed out.",
            "gh_sync_error_STORAGE": "Local storage failed. Changes remain pending.",
            "gh_sync_error_unknown": "Sync failed. Try again.",
            "grp_api_key": "API Key",
            "lbl_api_key": "Optional API Key",
            "desc_api_key": "Your saved API Key is never autofilled or shown in plain text. It is used only for /api/v2/* requests on this site",
            "ph_api_key": "Enter API Key",
            "btn_api_key_save": "Save API Key",
            "btn_api_key_clear": "Clear",
            "btn_api_key_test": "Test",
            "storage_write_failed": "Save failed. Check userscript storage and try again.",
            "api_key_saved": "API Key saved",
            "api_key_cleared": "API Key cleared",
            "api_key_empty": "Enter or save an API Key first",
            "api_key_testing": "Testing...",
            "api_key_test_success": "Test succeeded",
            "api_key_test_failure": "Test failed",
            "api_key_configured": "Configured",
            "api_key_not_configured": "Not configured",
            "btn_cancel": "Cancel",
            "btn_save": "Save Settings",
            "btn_save_reload": "Save & Reload",
            "confirm_update": "Redownload translation database from EhTagTranslation?",
            "btn_confirm_again": "Click again to confirm",
            "grp_backup": "Backup & Reset",
            "desc_backup": "Backups include general settings (including Pause history and Hide covers) and exclude the API key, GitHub token and cloud sync settings. Import replaces only the settings in the file and merges reading progress, page bookmarks and notes, gallery summaries, Read Later, blocked galleries, preferred tags, filter presets, custom tag aliases and saved searches. Local entries take priority for presets (up to 20), aliases (up to 500) and saved searches (up to 30).",
            "btn_export": "Export Settings",
            "btn_import": "Import Settings",
            "btn_reset": "Restore Defaults",
            "confirm_reset": "Restore defaults and reload. Your interface language, API key, GitHub token, cloud sync settings, reading history and separately saved lists will be kept.",
            "msg_export_done": "Settings file exported",
            "msg_export_failed": "Export failed. Check your userscript manager’s storage and try again.",
            "msg_import_invalid": "Import failed: not a valid nHentai Pro settings file",
            "msg_import_incomplete": "Import incomplete. Saved changes are kept. Check your userscript manager’s storage and import again.",
            "menu_force_update": "Force update translation database",
            "menu_toggle_settings_button": "Show/hide the on-page settings button",
            "menu_open_settings": "Open settings",
            "qt_parodies": "Parodies",
            "qt_characters": "Characters",
            "qt_tags": "Tags",
            "qt_artists": "Artists",
            "qt_groups": "Groups",
            "qt_languages": "Languages",
            "qt_pages": "Pages",
            "qt_exclude": "⊖ Exclude",
            "qt_exclude_hint": "Exclude the next suggestion or quick tag, except pages",
            "qt_saved": "★ Saved",
            "qt_more": "More",
            "saved_searches": "Saved searches",
            "saved_search_name": "Name (optional)",
            "saved_search_add": "Save search",
            "saved_search_empty": "No saved searches yet",
            "saved_search_no_query": "Enter a search query first",
            "saved_search_full": "Limit of 30 searches reached. Delete one to save another.",
            "saved_search_delete": "Delete “{name}”",
            "saved_search_read_failed": "Could not load saved searches. Check your userscript manager’s storage.",
            "lang_all": "All",
            "btn_settings": "Settings",
            "library_nav": "Reading",
            "library_title": "Reading library",
            "library_action_start": "Start reading",
            "library_action_continue": "Continue",
            "library_action_reopen": "Open reader",
            "library_action_detail": "View details",
            "library_bookmarks_count": "Page bookmarks · {count}",
            "library_continue": "Continue",
            "library_later": "Read later",
            "library_finished": "Finished",
            "library_bookmarks": "Bookmarks",
            "library_bookmark_note": "Edit note",
            "library_bookmark_changed": "Bookmark changed or could not be saved. Check and retry.",
            "library_bookmark_search": "Search titles, IDs or bookmark notes",
            "library_search": "Search by title or gallery ID",
            "library_pause": "Pause history",
            "library_resume": "Resume history",
            "library_paused": "Gallery summaries are paused. The reader still saves page numbers.",
            "library_hide": "Hide covers",
            "library_show": "Show covers",
            "library_clear": "Clear history",
            "library_current": "Current tab · {tab} ({count})",
            "library_all": "All records",
            "library_confirm_progress": "Clear all progress in this tab? Read later marks will stay.",
            "library_confirm_later": "Remove all Read later marks? Reading progress will stay.",
            "library_confirm_all": "Permanently delete all progress, summaries and Read later marks?",
            "library_confirm": "Confirm clear",
            "library_remove": "Delete this gallery’s progress and record",
            "library_unmark": "Remove from Read later",
            "library_added": "Added to Read later",
            "library_removed": "Removed from Read later",
            "library_empty": "No records in this tab yet",
            "library_no_match": "No matches in this tab",
            "library_not_started": "Not started",
            "library_no_time": "Time unknown",
            "library_read_failed": "Could not load records. Check userscript storage and try again.",
            "gallery_block_added": "Blocked #{id}",
            "gallery_block": "Hide this gallery",
            "gallery_block_restore": "Blocked · Restore",
            "gallery_unblock": "Blocked (unblock)",
            "gallery_block_search": "Search by title or ID",
            "gallery_block_sort": "Sort by",
            "gallery_block_time": "Recently blocked",
            "gallery_block_title": "Title",
            "gallery_block_clear": "Clear all",
            "gallery_block_confirm": "Clear all blocked galleries?",
            "gallery_block_export": "Export",
            "gallery_block_import": "Merge import",
            "gallery_block_merged": "Merged {n} galleries",
            "gallery_block_import_error": "Import failed. Check the file and storage.",
            "gallery_block_bulk": "Restore selected ({n})",
            "gallery_block_list": "Blocked galleries",
            "gallery_restore": "Restore",
            "gallery_block_more": "Show more",
            "gallery_block_empty": "No matching galleries",
            "gallery_preferred": "Preferred tags",
            "gallery_resolving_tags": "Resolving preferred tag IDs…",
            "gallery_unresolved_tags": "Some keywords have no site tag ID and only match titles or loaded tags.",
            "gallery_later_error": "Could not load Read later",
            "gallery_filter_count": "{total} loaded · {shown} shown ({blocked} blocked)",
            "gallery_filter_summary": "{total} loaded · {shown} shown",
            "gallery_filter": "Filters",
            "gallery_block_manage": "Manage blocks",
            "gallery_filter_clear": "Clear",
            "gallery_reveal_count": "Reveal {count} hidden",
            "gallery_reset_once": "Clear temporary filters",
            "reason_site": "Account tags",
            "reason_lang": "Language",
            "reason_local": "Hidden galleries",
            "hidden_elsewhere": "{n} also hidden by other filters",
            "hidden_total": "{n} hidden · See why",
            "reason_once": " (first reason per card)",
            "filter_more": "More pages available",
            "filter_end": "End of list",
            "filter_checked": "Checked {n} galleries. No matches.",
            "filter_retry": "Retry",
            "filter_next": "Check next page",
            "gallery_manage_blocklist": "Manage blocks",
            "gallery_clear_filters": "Clear filters",
            "gallery_unread": "Unread",
            "gallery_reading": "Reading",
            "gallery_status": "Reading status",
            "gallery_pages": "Min. pages",
            "gallery_any": "Any",
            "gallery_custom": "Custom",
            "gallery_later": "Read later",
            "gallery_quick_block": "Quick block mode",
            "gallery_keywords": "Comma-separated keywords",
            "gallery_only_preferred": "Matches only",
            "gallery_local_note": "Uses loaded data only. Unknown page counts or tags stay visible.",
            "gallery_hide_again": "Hide again",
            "gallery_reveal": "Reveal blocked",
            "reading_mode_thumbnails": "Thumbnails",
            "reading_mode_bookmark": "Bookmark this page (B)",
            "reading_mode_bookmark_added": "Bookmarked page {page}",
            "reading_mode_bookmark_removed": "Removed bookmark for page {page}",
            "reading_mode_bookmark_limit": "Up to {count} bookmarks per gallery",
            "reading_mode_bookmarked": "Bookmarked",
            "reading_mode_thumb_all": "All",
            "reading_mode_thumb_bookmarked": "★ Bookmarks ({count})",
            "reading_mode_thumb_failed": "⚠ Failed ({count})",
            "reading_mode_thumb_no_bookmarks": "No bookmarks yet",
            "reading_mode_thumb_no_failures": "No failed pages",
            "reading_mode_jump_back": "Back to page {page}",
            "reading_mode_thumbnail_error": "Page {page} failed to load",
            "favorite_auth": "Session expired. Sign in again or check your API key.",
            "favorite_forbidden": "Favorites access denied. Check your account or API key permissions.",
            "favorite_limited": "Too many favorite requests. Try again later.",
            "favorite_timeout": "Favorite request timed out. Check the status again.",
            "favorite_error": "Could not confirm favorite status. Check your connection and try again.",
            "favorite_remove": "Unfavorite",
            "favorite_add": "Favorite",
            "favorite_login": "Sign in to use favorites",
            "favorite_pending": "Updating favorite status",
            "favorite_unknown": "Favorite status unknown. Click to check.",
            "explore_search": "Multi-Tag Search",
            "explore_submit": "Search",
            "explore_clear": "Clear",
            "explore_exit": "Exit",
            "explore_count": "{include} included · {exclude} excluded",
            "explore_hide_read": "Hide finished",
            "explore_highlight_artist": "Highlight same artist",
            "explore_same_artist": "Same artist",
            "preview_later_remove": "Remove from Read Later",
            "preview_later_add": "Read Later",
            "preview_later_error": "Could not update Read Later. Try again.",
            "preview_block": "Hide this gallery",
            "preview_block_error": "Could not block this gallery. Try again.",
            "lbl_all_lang": "All Languages",
            "lang_cn": "Chinese",
            "lang_en": "English",
            "lang_jp": "Japanese",
            "loading_index": "Preparing index in background...",
            "preview_tags": "TAGS",
            "preview_loading": "Loading...",
            "preview_no_tags": "No tags",
            "preview_page_prefix": "Pg ",
            "preview_group_artists": "Artists",
            "preview_group_parodies": "Parodies",
            "preview_group_characters": "Characters",
            "preview_group_tags": "Tags",
            "reading_mode_enter": "Scroll Reader",
            "reading_mode_continue": "Continue",
            "reading_mode_retry": "Failed to load. Click to retry",
            "reading_mode_page_number": "Page {page}",
            "reading_mode_failed_count": "{count} failed",
            "reading_mode_locate": "Go to",
            "reading_mode_retry_page": "Retry",
            "reading_mode_retry_all": "Retry all",
            "reading_mode_cancel_retry": "Cancel retries",
            "reading_mode_dismiss": "Close",
            "reading_mode_finished": "End of gallery",
            "reading_mode_back_list": "Back to list",
            "reading_mode_detail": "Gallery details",
            "reading_mode_restart": "Read again",
            "reading_mode_close": "Exit Reader",
            "reading_mode_short_close": "Exit",
            "reading_mode_short_width": "Width",
            "reading_mode_short_height": "Height",
            "reading_mode_short_fullscreen": "Full",
            "reading_mode_prev": "Previous page",
            "reading_mode_next": "Next page",
            "reading_mode_adjust": "Adjust",
            "reading_mode_open_failed": "Failed to open reading mode. Please try again later",
            "reading_mode_tool_scale_label": "Scale",
            "reading_mode_tool_gap_label": "Gap",
            "reading_mode_tool_scale_tip": "Type a percent, or hold Ctrl and use the wheel to scale live",
            "reading_mode_tool_gap_tip": "Type the image gap in pixels",
            "reading_mode_tool_page_label": "Page",
            "reading_mode_tool_page_tip": "Type a page number and press Enter to jump",
            "reading_mode_tool_speed_label": "Speed",
            "reading_mode_tool_speed_tip": "Auto-scroll speed (pixels per second)",
            "reading_mode_fit_width": "Fit width",
            "reading_mode_fit_height": "Fit height",
            "reading_mode_fit_tip": "Switch between fit width and fit height",
            "reading_mode_autoscroll": "Auto scroll",
            "reading_mode_autoscroll_tip": "Auto scroll (A). Click the page or press again to stop",
            "reading_mode_fullscreen": "Fullscreen",
            "reading_mode_fullscreen_tip": "Fullscreen (F)",
            "reading_mode_fullscreen_failed": "The browser refused the fullscreen request",
            "reading_progress_finished": "Read",
            "infinite_ready": "Click or scroll down to load the next page",
            "infinite_limited": "Rate limited (429). Please wait {seconds} seconds.",
            "infinite_auth": "Sign in again or check API Key permissions, then click to retry.",
            "infinite_sync": "Syncing pagination state...",
            "infinite_loading": "Loading the next page...",
            "infinite_done": "All pages loaded",
            "infinite_bad_request": "Page request rejected (400). Check the search or sort options and retry.",
            "infinite_error": "Network or server error. Retrying shortly.",
            "infinite_error_manual": "Loading failed repeatedly. Click here to retry",
            "infinite_paused_empty": "{count} pages in a row had nothing matching your filters. Click here to keep loading",
            "infinite_page_marker": "Page {page}",
            "db_status_downloading": "Downloading translation database...",
            "db_status_checking": "Checking for database updates...",
            "db_status_latest": "Database is up to date",
            "db_status_fallback": "Primary source failed, trying mirror...",
            "db_status_done": "Update complete!",
            "db_status_done_fallback": "Update complete (mirror)",
            "db_status_failed_local": "Update failed, using local database",
            "db_status_failed": "Update failed"
        }
    };

    function getSettingsLanguage() {
        return Config.get('settingsLanguage') === 'en' ? 'en' : 'zh';
    }

    function getUIText(key, lang = getSettingsLanguage()) {
        const dict = SettingsUIDict[lang] || SettingsUIDict.zh;
        return dict[key] || SettingsUIDict.en[key] || key;
    }

    function setupSettingsUI() {
        GMCompat.registerMenuCommand(getUIText('menu_toggle_settings_button'), () => {
            const current = Config.get('showPageSettingsButton');
            Config.set('showPageSettingsButton', !current);
            updatePageSettingsButton();
        }, updatePageSettingsButton);
        // 菜单回调会收到事件参数，不能直接当作 showSettingsModal 的选项传入。
        GMCompat.registerMenuCommand(getUIText('menu_open_settings'), () => showSettingsModal(), updatePageSettingsButton);
    }

    const NAVBAR_TOGGLE_SELECTOR = 'button[aria-expanded], .collapse-button, .hamburger, .menu-toggle';

    function detectNavbarLayout(menuLeft) {
        const visibleRect = node => {
            const rect = node.getBoundingClientRect();
            return rect.width && rect.height && getComputedStyle(node).visibility === 'visible' ? rect : null;
        };
        const visible = visibleRect(menuLeft);
        if (visible) {
            // 只测量原站项，避免自己的宽度和排列反过来决定布局。
            let first;
            for (const item of menuLeft.children) {
                if (!item.matches('li:not(.nh-nav-item)')) continue;
                const second = visibleRect(item);
                if (!second) continue;
                if (!first) {
                    first = second;
                    continue;
                }
                const dy = second.top - first.top;
                const halfHeight = Math.min(first.height, second.height) / 2;
                if (dy >= halfHeight && Math.abs(second.left - first.left) <= 2) return 'drawer';
                if (Math.abs(dy) < halfHeight && Math.abs(second.left - first.left) > 2) return 'inline';
                break;
            }
        }

        const nav = menuLeft.closest('nav');
        const hasToggle = Array.from(nav?.querySelectorAll(NAVBAR_TOGGLE_SELECTOR) || []).some(button => {
            if (button.closest('.nh-nav-item, form') || !visibleRect(button)) return false;
            const controls = button.getAttribute('aria-controls');
            return !controls || controls.split(/\s+/).some(id => document.getElementById(id)?.contains(menuLeft));
        });
        if (hasToggle) return 'drawer';
        if (!visible) return menuLeft.dataset.nhNavLayout || 'inline';
        return getComputedStyle(menuLeft).flexDirection === 'column' ? 'drawer' : 'inline';
    }

    function syncNavbarLayout(nav = document.querySelector('nav')) {
        const menuLeft = nav?.querySelector('ul.menu.left');
        if (!menuLeft) return;
        const layout = detectNavbarLayout(menuLeft);
        if (menuLeft.dataset.nhNavLayout === layout) return;
        menuLeft.dataset.nhNavLayout = layout;
        updateLanguageFilterLabel(menuLeft);
    }

    function updatePageSettingsButton() {
        const navLeft = document.querySelector('ul.menu.left');
        const existingBtn = document.getElementById('nh-web-settings-btn');
        const show = !GMCompat.capabilities.menuCommand || Config.get('showPageSettingsButton');

        if (show) {
            if (navLeft && !existingBtn) {
                const li = document.createElement('li');
                li.id = 'nh-web-settings-btn';
                li.className = 'nh-nav-item';
                li.innerHTML = `<a href="javascript:void(0)" class="link"><i class="fa fa-cog"></i>${getUIText('btn_settings')}</a>`;
                li.onclick = (e) => {
                    e.preventDefault();
                    showSettingsModal();
                };
                navLeft.insertBefore(li, navLeft.firstChild);
            }
        } else {
            if (existingBtn) {
                existingBtn.remove();
            }
        }
        if (navLeft && typeof ReadingLibraryUI !== 'undefined' && !document.getElementById('nh-library-nav-btn')) {
            ensureReadingLibraryStyles();
            const li = document.createElement('li');
            li.className = 'nh-nav-item nh-library-nav';
            const button = document.createElement('button');
            button.id = 'nh-library-nav-btn';
            button.type = 'button';
            button.title = getUIText('library_nav');
            button.setAttribute('aria-label', button.title);
            button.setAttribute('aria-haspopup', 'dialog');
            button.innerHTML = `<svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none"
                stroke="currentColor" stroke-width="1.8" stroke-linejoin="round">
                <path d="M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14"/></svg><span>${button.title}</span>`;
            button.onclick = () => ReadingLibraryUI.open('continue', button);
            li.appendChild(button);
            const settings = navLeft.querySelector('#nh-web-settings-btn');
            navLeft.insertBefore(li, settings ? settings.nextSibling : navLeft.firstChild);
        }
        syncNavbarLayout();
    }

    let langFilterOutsideClickBound = false;

    const NAVBAR_MENU_SELECTOR = 'nav, #site-menu';
    const HIDDEN_PROMO_SELECTOR = 'li[data-nh-promo-hidden="1"]';

    function isNavbarPromotion(link) {
        // HTMLAnchorElement.hostname 已经解析过 URL，不匹配查询串、路径或相似域名。
        if (/(^|\.)tsyndicate\.com\.?$/i.test(link.hostname || '')) return true;
        const text = link.textContent.replace(/[\p{P}\p{S}\u200d\ufe0f]+/gu, '').trim().replace(/\s+/g, ' ');
        if (/^ai\s*(?:sluts|jerk\s*off|porn)$/i.test(text)) return true;
        return /(^|\.)(twitter|x)\.com\.?$/i.test(link.hostname || '') && link.matches('ul.menu.left > li > a')
            && (/^(twitter|x)$/i.test(text) || (!text && !!link.querySelector('.fa-twitter')));
    }

    function hideNavbarPromotions(context) {
        const scope = context.closest?.(NAVBAR_MENU_SELECTOR) || context;
        const hidden = GALLERY_STATE_CLASSES.hidden;
        const previous = new Set(scope.querySelectorAll(HIDDEN_PROMO_SELECTOR));
        if (scope.matches?.(HIDDEN_PROMO_SELECTOR)) previous.add(scope);
        // 按最近的菜单行处理。一个条目可能有多个链接，不能由最后一个链接决定是否恢复。
        for (const link of scope.querySelectorAll(':is(' + NAVBAR_MENU_SELECTOR + ') :is(a, button)')) {
            // 正文也可能包含局部导航。跳过新匹配，仍让下方恢复被移入正文的旧菜单行。
            if (link.closest('main, #content, article')) continue;
            const item = link.closest('li');
            if (!item?.closest(NAVBAR_MENU_SELECTOR) || !isNavbarPromotion(link)) continue;
            previous.delete(item);
            if (item.classList.contains(hidden)) continue;
            item.dataset.nhPromoHidden = '1';
            item.classList.add(hidden);
        }
        for (const item of previous) {
            item.classList.remove(hidden);
            delete item.dataset.nhPromoHidden;
        }
    }

    const navbarLanguages = [
        { val: LANG_IDS.CHINESE, key: 'lang_cn' },
        { val: LANG_IDS.ENGLISH, key: 'lang_en' },
        { val: LANG_IDS.JAPANESE, key: 'lang_jp' }
    ];

    function updateLanguageFilterLabel(menuLeft) {
        const label = menuLeft.querySelector('#nh-lang-label');
        if (!label) return;
        const selection = Config.get('langFilter');
        const count = selection.length;
        const drawer = menuLeft.dataset.nhNavLayout === 'drawer';
        label.textContent = !count || count === navbarLanguages.length ? getUIText('lbl_all_lang')
            : selection.map(id => {
                const option = navbarLanguages.find(item => item.val === id);
                return drawer && option ? getUIText(option.key) : LANG_LABELS[id];
            }).join(', ');
        menuLeft.querySelector('.nh-lang-short').textContent = count === 1
            ? LANG_LABELS[selection[0]] : count === 2 ? '2' : 'ALL';
    }

    function setupLanguageFilterUI() {
        const navLeft = document.querySelector('ul.menu.left');
        if (!navLeft) return;

        hideNavbarPromotions(navLeft);

        if (!Config.get('showLangDropDown') || document.getElementById('nh-lang-filter')) {
            syncNavbarLayout();
            return;
        }

        const li = document.createElement('li');
        li.id = 'nh-lang-filter';
        li.className = 'nh-nav-item';

        const wrapper = document.createElement('div');
        wrapper.className = 'nh-lang-container';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('aria-haspopup', 'menu');
        btn.setAttribute('aria-controls', 'nh-lang-menu');
        btn.setAttribute('aria-expanded', 'false');
        btn.className = 'nh-lang-btn';
        btn.innerHTML = `<span id="nh-lang-label">${getUIText('lbl_all_lang')}</span><span class="nh-lang-short"></span><span class="nh-lang-arrow" aria-hidden="true">▾</span>`;

        const menu = document.createElement('div');
        menu.className = 'nh-lang-menu';
        menu.id = 'nh-lang-menu';
        menu.setAttribute('role', 'menu');
        menu.setAttribute('aria-label', getUIText('lbl_all_lang'));

        const options = [...navbarLanguages, { val: LANG_IDS.ALL, key: 'lang_all' }];
        const syncMenu = () => {
            const current = Config.get('langFilter');
            navbarLanguages.forEach((opt, index) => {
                menu.children[index].setAttribute('aria-checked', String(current.includes(opt.val)));
            });
            updateLanguageFilterLabel(navLeft);
        };
        menu.addEventListener('nh-language-refresh', syncMenu);
        const handleSelection = async val => {
            const current = Config.get('langFilter');
            const next = val === LANG_IDS.ALL ? [] : current.includes(val)
                ? current.filter(id => id !== val) : [...current, val];
            if (!current.length && !next.length) return;
            const draft = new Map();
            let saved = false;
            try {
                const write = Config.setMany({ langFilter: next }, draft);
                syncMenu();
                runLanguageFilter(document, next);
                saved = await write;
            } catch (error) {
                console.warn('[nHentai Pro] 语言筛选保存失败', error);
            }
            if (!saved) {
                // 仅回滚本次仍未提交的值，保留之后的选择。
                Config.rollbackDraft(draft);
                syncMenu();
                runLanguageFilter(document, Config.get('langFilter'));
                showToast(getUIText('storage_write_failed'), { type: 'error' });
            }
        };
        options.forEach(opt => {
            const item = document.createElement('button');
            const reset = opt.val === LANG_IDS.ALL;
            item.type = 'button';
            item.setAttribute('role', reset ? 'menuitem' : 'menuitemcheckbox');
            item.className = reset ? 'nh-lang-all' : 'nh-lang-item';
            item.textContent = getUIText(opt.key);
            item.onclick = e => {
                e.stopPropagation();
                item.focus();
                return handleSelection(opt.val);
            };
            menu.appendChild(item);
        });

        btn.onclick = (e) => {
            e.stopPropagation();
            setOpen(!menu.classList.contains('show'));
        };
        function setOpen(open) {
            menu.classList.toggle('show', open);
            btn.classList.toggle('active', open);
            btn.setAttribute('aria-expanded', String(open));
        }
        wrapper.onkeydown = event => {
            if (event.key === 'Escape') {
                setOpen(false);
                btn.focus();
            } else if (['ArrowDown','ArrowUp'].includes(event.key)) {
                event.preventDefault();
                setOpen(true);
                const index = [...menu.children].indexOf(event.target);
                const step = event.key === 'ArrowDown' ? 1 : -1;
                const count = menu.children.length;
                menu.children[((index < 0 && step < 0 ? 0 : index) + step + count) % count].focus();
            }
        };
        wrapper.onfocusout = event => {
            if (event.relatedTarget && !wrapper.contains(event.relatedTarget)) setOpen(false);
        };

        // 导航栏重建时筛选器会被重新创建，外部点击关闭只绑定一次，避免监听与旧节点累积。
        if (!langFilterOutsideClickBound) {
            langFilterOutsideClickBound = true;
            document.addEventListener('click', (e) => {
                const container = document.querySelector('#nh-lang-filter .nh-lang-container');
                if (!container || container.contains(e.target)) return;
                container.querySelector('.nh-lang-menu')?.classList.remove('show');
                container.querySelector('.nh-lang-btn')?.classList.remove('active');
                container.querySelector('.nh-lang-btn')?.setAttribute('aria-expanded','false');
            });
        }

        wrapper.appendChild(btn);
        wrapper.appendChild(menu);
        li.appendChild(wrapper);

        navLeft.appendChild(li);
        syncNavbarLayout();
        syncMenu();
    }

