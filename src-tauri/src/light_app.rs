use axum::{
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, Method, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::any,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    net::SocketAddr,
    path::PathBuf,
    process::Command,
    sync::{Arc, Mutex},
};
use tauri::Manager;
use tokio::sync::oneshot;

const CONFIG_DIR_NAME: &str = ".cc-switch-light";
const DATA_FILE_NAME: &str = "profiles.json";
const DEFAULT_LISTEN: &str = "127.0.0.1:15721";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AppId {
    Claude,
    Codex,
}

impl AppId {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderProfile {
    pub id: String,
    pub app: AppId,
    pub name: String,
    pub protocol: String,
    pub base_url: String,
    pub default_model: String,
    #[serde(default)]
    pub model_map: BTreeMap<String, String>,
    #[serde(default)]
    pub secret_ref: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchProfile {
    pub id: String,
    pub app: AppId,
    pub name: String,
    pub provider_profile_id: String,
    pub launcher_name: String,
    #[serde(default)]
    pub mcp_server_ids: Vec<String>,
    #[serde(default)]
    pub skill_ids: Vec<String>,
    pub proxy_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct McpServer {
    pub id: String,
    pub name: String,
    pub config: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillEntry {
    pub id: String,
    pub name: String,
    pub directory: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionRegistry {
    #[serde(default)]
    pub mcp_servers: Vec<McpServer>,
    #[serde(default)]
    pub skills: Vec<SkillEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyRoute {
    pub app: AppId,
    pub profile_id: String,
    pub provider_profile_id: String,
    pub listen_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LightData {
    pub version: u32,
    pub provider_profiles: Vec<ProviderProfile>,
    pub launch_profiles: Vec<LaunchProfile>,
    pub extension_registry: ExtensionRegistry,
    #[serde(default)]
    pub proxy_routes: Vec<ProxyRoute>,
}

impl Default for LightData {
    fn default() -> Self {
        Self {
            version: 1,
            provider_profiles: vec![
                ProviderProfile {
                    id: "claude-env".into(),
                    app: AppId::Claude,
                    name: "Claude API via ENV".into(),
                    protocol: "anthropic".into(),
                    base_url: "https://api.anthropic.com".into(),
                    default_model: "claude-sonnet-4-6".into(),
                    model_map: BTreeMap::new(),
                    secret_ref: "${ANTHROPIC_API_KEY}".into(),
                    headers: BTreeMap::new(),
                    enabled: true,
                },
                ProviderProfile {
                    id: "codex-openai-env".into(),
                    app: AppId::Codex,
                    name: "Codex OpenAI via ENV".into(),
                    protocol: "openai-compatible".into(),
                    base_url: "https://api.openai.com/v1".into(),
                    default_model: "gpt-5.4".into(),
                    model_map: BTreeMap::new(),
                    secret_ref: "${OPENAI_API_KEY}".into(),
                    headers: BTreeMap::new(),
                    enabled: true,
                },
            ],
            launch_profiles: vec![
                LaunchProfile {
                    id: "claude-default".into(),
                    app: AppId::Claude,
                    name: "Claude default".into(),
                    provider_profile_id: "claude-env".into(),
                    launcher_name: "claude-light".into(),
                    mcp_server_ids: Vec::new(),
                    skill_ids: Vec::new(),
                    proxy_mode: "profile-proxy".into(),
                },
                LaunchProfile {
                    id: "codex-default".into(),
                    app: AppId::Codex,
                    name: "Codex default".into(),
                    provider_profile_id: "codex-openai-env".into(),
                    launcher_name: "codex-light".into(),
                    mcp_server_ids: Vec::new(),
                    skill_ids: Vec::new(),
                    proxy_mode: "profile-proxy".into(),
                },
            ],
            extension_registry: ExtensionRegistry::default(),
            proxy_routes: Vec::new(),
        }
    }
}

#[derive(Default)]
pub struct LightState {
    proxy: Mutex<Option<ProxyRuntime>>,
}

struct ProxyRuntime {
    listen_url: String,
    stop_tx: Option<oneshot::Sender<()>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightAppState {
    pub config_dir: String,
    pub data_path: String,
    pub bin_dir: String,
    pub data: LightData,
    pub proxy: ProxyStatus,
    pub cli: CliStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatus {
    pub running: bool,
    pub listen_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub claude: Option<String>,
    pub codex: Option<String>,
}

fn home_dir() -> Result<PathBuf, String> {
    dirs::home_dir().ok_or_else(|| "无法定位用户主目录".to_string())
}

fn config_dir() -> Result<PathBuf, String> {
    Ok(home_dir()?.join(CONFIG_DIR_NAME))
}

fn data_path() -> Result<PathBuf, String> {
    Ok(config_dir()?.join(DATA_FILE_NAME))
}

fn bin_dir() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("bin"))
}

fn load_data() -> Result<LightData, String> {
    let path = data_path()?;
    if !path.exists() {
        let data = LightData::default();
        save_data(&data)?;
        return Ok(data);
    }

    let text = fs::read_to_string(&path).map_err(|e| format!("读取 {} 失败: {e}", path.display()))?;
    serde_json::from_str(&text).map_err(|e| format!("解析 {} 失败: {e}", path.display()))
}

fn save_data(data: &LightData) -> Result<(), String> {
    let path = data_path()?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建 {} 失败: {e}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(data).map_err(|e| format!("序列化配置失败: {e}"))?;
    atomic_write(&path, text.as_bytes())
}

fn atomic_write(path: &PathBuf, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| "配置路径无效".to_string())?;
    fs::create_dir_all(parent).map_err(|e| format!("创建 {} 失败: {e}", parent.display()))?;
    let tmp = parent.join(format!(
        ".{}.tmp.{}",
        path.file_name().and_then(|s| s.to_str()).unwrap_or(DATA_FILE_NAME),
        std::process::id()
    ));
    fs::write(&tmp, bytes).map_err(|e| format!("写入 {} 失败: {e}", tmp.display()))?;
    fs::rename(&tmp, path).map_err(|e| format!("替换 {} 失败: {e}", path.display()))
}

fn proxy_status(state: &LightState) -> ProxyStatus {
    let guard = state.proxy.lock().expect("proxy mutex poisoned");
    match guard.as_ref() {
        Some(runtime) => ProxyStatus {
            running: true,
            listen_url: runtime.listen_url.clone(),
        },
        None => ProxyStatus {
            running: false,
            listen_url: format!("http://{DEFAULT_LISTEN}"),
        },
    }
}

fn cli_status() -> CliStatus {
    CliStatus {
        claude: find_command("claude"),
        codex: find_command("codex"),
    }
}

fn find_command(command: &str) -> Option<String> {
    Command::new("sh")
        .arg("-lc")
        .arg(format!("command -v {command}"))
        .output()
        .ok()
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

#[tauri::command]
pub fn get_light_state(state: tauri::State<'_, LightState>) -> Result<LightAppState, String> {
    let data = load_data()?;
    let config_dir = config_dir()?;
    let data_path = data_path()?;
    let bin_dir = bin_dir()?;
    Ok(LightAppState {
        config_dir: config_dir.to_string_lossy().to_string(),
        data_path: data_path.to_string_lossy().to_string(),
        bin_dir: bin_dir.to_string_lossy().to_string(),
        data,
        proxy: proxy_status(&state),
        cli: cli_status(),
    })
}

#[tauri::command]
pub fn save_provider_profile(profile: ProviderProfile) -> Result<LightData, String> {
    validate_provider(&profile)?;
    let mut data = load_data()?;
    upsert_by_id(&mut data.provider_profiles, profile, |p| &p.id);
    save_data(&data)?;
    Ok(data)
}

#[tauri::command]
pub fn delete_provider_profile(id: String) -> Result<LightData, String> {
    let mut data = load_data()?;
    data.provider_profiles.retain(|p| p.id != id);
    data.launch_profiles.retain(|p| p.provider_profile_id != id);
    save_data(&data)?;
    Ok(data)
}

#[tauri::command]
pub fn save_launch_profile(profile: LaunchProfile) -> Result<LightData, String> {
    validate_launcher(&profile)?;
    let mut data = load_data()?;
    if !data.provider_profiles.iter().any(|p| p.id == profile.provider_profile_id) {
        return Err("启动配置引用了不存在的 provider profile".into());
    }
    upsert_by_id(&mut data.launch_profiles, profile, |p| &p.id);
    save_data(&data)?;
    Ok(data)
}

#[tauri::command]
pub fn delete_launch_profile(id: String) -> Result<LightData, String> {
    let mut data = load_data()?;
    data.launch_profiles.retain(|p| p.id != id);
    save_data(&data)?;
    Ok(data)
}

#[tauri::command]
pub fn generate_all_launchers() -> Result<Vec<String>, String> {
    let data = load_data()?;
    data.launch_profiles
        .iter()
        .map(|profile| generate_launcher(profile.id.clone()))
        .collect()
}

#[tauri::command]
pub fn save_mcp_server(server: McpServer) -> Result<LightData, String> {
    if server.id.trim().is_empty() || server.name.trim().is_empty() {
        return Err("MCP id 和名称不能为空".into());
    }
    let mut data = load_data()?;
    upsert_by_id(&mut data.extension_registry.mcp_servers, server, |s| &s.id);
    save_data(&data)?;
    Ok(data)
}

#[tauri::command]
pub fn delete_mcp_server(id: String) -> Result<LightData, String> {
    let mut data = load_data()?;
    data.extension_registry.mcp_servers.retain(|server| server.id != id);
    for profile in data.launch_profiles.iter_mut() {
        profile.mcp_server_ids.retain(|server_id| server_id != &id);
    }
    save_data(&data)?;
    Ok(data)
}

#[tauri::command]
pub fn save_skill_entry(skill: SkillEntry) -> Result<LightData, String> {
    if skill.id.trim().is_empty() || skill.directory.trim().is_empty() {
        return Err("Skill id 和目录不能为空".into());
    }
    let mut data = load_data()?;
    upsert_by_id(&mut data.extension_registry.skills, skill, |s| &s.id);
    save_data(&data)?;
    Ok(data)
}

#[tauri::command]
pub fn delete_skill_entry(id: String) -> Result<LightData, String> {
    let mut data = load_data()?;
    data.extension_registry.skills.retain(|skill| skill.id != id);
    for profile in data.launch_profiles.iter_mut() {
        profile.skill_ids.retain(|skill_id| skill_id != &id);
    }
    save_data(&data)?;
    Ok(data)
}

fn upsert_by_id<T>(items: &mut Vec<T>, item: T, id: impl Fn(&T) -> &String) {
    let item_id = id(&item).clone();
    if let Some(existing) = items.iter_mut().find(|current| id(current) == &item_id) {
        *existing = item;
    } else {
        items.push(item);
    }
}

fn validate_provider(profile: &ProviderProfile) -> Result<(), String> {
    if profile.id.trim().is_empty() || profile.name.trim().is_empty() {
        return Err("provider id 和名称不能为空".into());
    }
    if profile.base_url.trim().is_empty() || profile.default_model.trim().is_empty() {
        return Err("base URL 和默认模型不能为空".into());
    }
    if !(profile.base_url.starts_with("http://") || profile.base_url.starts_with("https://")) {
        return Err("base URL 必须以 http:// 或 https:// 开头".into());
    }
    Ok(())
}

fn validate_launcher(profile: &LaunchProfile) -> Result<(), String> {
    if profile.id.trim().is_empty() || profile.name.trim().is_empty() {
        return Err("launcher id 和名称不能为空".into());
    }
    if profile.launcher_name.contains('/') || profile.launcher_name.trim().is_empty() {
        return Err("launcher 名称不能包含路径分隔符".into());
    }
    Ok(())
}

#[tauri::command]
pub fn generate_launcher(profile_id: String) -> Result<String, String> {
    let data = load_data()?;
    let profile = data
        .launch_profiles
        .iter()
        .find(|p| p.id == profile_id)
        .ok_or_else(|| "启动配置不存在".to_string())?;
    let provider = data
        .provider_profiles
        .iter()
        .find(|p| p.id == profile.provider_profile_id)
        .ok_or_else(|| "provider profile 不存在".to_string())?;
    let bin = bin_dir()?;
    fs::create_dir_all(&bin).map_err(|e| format!("创建 {} 失败: {e}", bin.display()))?;
    let path = bin.join(&profile.launcher_name);
    let script = launcher_script(profile, provider)?;
    atomic_write(&path, script.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o755))
            .map_err(|e| format!("设置 {} 可执行权限失败: {e}", path.display()))?;
    }
    Ok(path.to_string_lossy().to_string())
}

fn launcher_script(profile: &LaunchProfile, provider: &ProviderProfile) -> Result<String, String> {
    let config = config_dir()?;
    let proxy_url = format!("http://{DEFAULT_LISTEN}/{}/{}", profile.app.as_str(), profile.id);
    let mcp_path = config.join("generated").join(format!("{}-mcp.json", profile.id));
    let settings_path = config.join("generated").join(format!("{}-settings.json", profile.id));
    let codex_home = config.join("codex-homes").join(&profile.id);
    let codex_profile = codex_home.join(format!("{}.config.toml", profile.id));
    fs::create_dir_all(mcp_path.parent().expect("generated parent exists"))
        .map_err(|e| format!("创建 generated 目录失败: {e}"))?;
    fs::create_dir_all(&codex_home).map_err(|e| format!("创建 Codex HOME 失败: {e}"))?;
    write_extension_files(profile, provider, &mcp_path, &settings_path, &codex_profile)?;

    let command = match profile.app {
        AppId::Claude => format!(
            "exec claude --settings '{}' --mcp-config '{}' --strict-mcp-config --append-system-prompt 'cc-switch-light profile: {}' \"$@\"",
            shell_escape(&settings_path.to_string_lossy()),
            shell_escape(&mcp_path.to_string_lossy()),
            shell_escape(&profile.name)
        ),
        AppId::Codex => format!(
            "export CODEX_HOME='{}'\nexec codex --profile-v2 '{}' -c model_provider='\"cc-switch-light\"' \"$@\"",
            shell_escape(&codex_home.to_string_lossy()),
            shell_escape(&profile.id)
        ),
    };

    Ok(format!(
        "#!/usr/bin/env sh\nset -eu\nexport CC_SWITCH_LIGHT_PROFILE='{}'\nexport CC_SWITCH_LIGHT_PROVIDER='{}'\nexport CC_SWITCH_LIGHT_PROXY='{}'\nexport ANTHROPIC_BASE_URL='{}'\nexport ANTHROPIC_AUTH_TOKEN='${{ANTHROPIC_AUTH_TOKEN:-}}'\nexport OPENAI_BASE_URL='{}'\n{}\n",
        shell_escape(&profile.id),
        shell_escape(&provider.id),
        shell_escape(&proxy_url),
        shell_escape(&proxy_url),
        shell_escape(&proxy_url),
        command
    ))
}

fn write_extension_files(
    profile: &LaunchProfile,
    provider: &ProviderProfile,
    mcp_path: &PathBuf,
    settings_path: &PathBuf,
    codex_profile: &PathBuf,
) -> Result<(), String> {
    let data = load_data()?;
    let mcp_servers = data
        .extension_registry
        .mcp_servers
        .iter()
        .filter(|server| profile.mcp_server_ids.contains(&server.id))
        .map(|server| (server.name.clone(), server.config.clone()))
        .collect::<serde_json::Map<_, _>>();
    let mcp_json = json!({ "mcpServers": mcp_servers });
    atomic_write(
        mcp_path,
        serde_json::to_string_pretty(&mcp_json)
            .map_err(|e| format!("序列化 MCP 配置失败: {e}"))?
            .as_bytes(),
    )?;

    let settings_json = json!({
        "env": {
            "ANTHROPIC_BASE_URL": format!("http://{DEFAULT_LISTEN}/{}/{}", profile.app.as_str(), profile.id)
        }
    });
    atomic_write(
        settings_path,
        serde_json::to_string_pretty(&settings_json)
            .map_err(|e| format!("序列化 Claude settings 失败: {e}"))?
            .as_bytes(),
    )?;

    let toml = format!(
        "model_provider = \"cc-switch-light\"\nmodel = \"{}\"\n\n[model_providers.cc-switch-light]\nname = \"cc-switch-light\"\nbase_url = \"http://{DEFAULT_LISTEN}/{}/{}\"\nwire_api = \"responses\"\n",
        provider.default_model,
        profile.app.as_str(),
        profile.id
    );
    atomic_write(codex_profile, toml.as_bytes())?;
    Ok(())
}

fn shell_escape(value: &str) -> String {
    value.replace('\'', "'\"'\"'")
}

#[tauri::command]
pub async fn start_profile_proxy(state: tauri::State<'_, LightState>) -> Result<ProxyStatus, String> {
    {
        let guard = state.proxy.lock().expect("proxy mutex poisoned");
        if guard.is_some() {
            return Ok(proxy_status(&state));
        }
    }

    let shared = Arc::new(ProxyShared {});
    let app = Router::new()
        .route("/:app/:profile/*tail", any(proxy_request))
        .with_state(shared);
    let addr: SocketAddr = DEFAULT_LISTEN.parse().map_err(|e| format!("监听地址无效: {e}"))?;
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .map_err(|e| format!("启动代理失败: {e}"))?;
    let (tx, rx) = oneshot::channel::<()>();
    tauri::async_runtime::spawn(async move {
        let server = axum::serve(listener, app).with_graceful_shutdown(async {
            let _ = rx.await;
        });
        if let Err(err) = server.await {
            log::error!("cc-switch-light proxy stopped with error: {err}");
        }
    });

    let mut guard = state.proxy.lock().expect("proxy mutex poisoned");
    *guard = Some(ProxyRuntime {
        listen_url: format!("http://{DEFAULT_LISTEN}"),
        stop_tx: Some(tx),
    });
    Ok(proxy_status(&state))
}

#[tauri::command]
pub fn stop_profile_proxy(state: tauri::State<'_, LightState>) -> Result<ProxyStatus, String> {
    let mut guard = state.proxy.lock().expect("proxy mutex poisoned");
    if let Some(mut runtime) = guard.take() {
        if let Some(tx) = runtime.stop_tx.take() {
            let _ = tx.send(());
        }
    }
    Ok(proxy_status(&state))
}

#[derive(Clone)]
struct ProxyShared {}

async fn proxy_request(
    State(_state): State<Arc<ProxyShared>>,
    Path((app, profile, tail)): Path<(String, String, String)>,
    method: Method,
    headers: HeaderMap,
    uri: Uri,
    body: Bytes,
) -> Response {
    match forward_profile_request(app, profile, tail, method, headers, uri, body).await {
        Ok(response) => response,
        Err(message) => (StatusCode::BAD_GATEWAY, Json(json!({ "error": message }))).into_response(),
    }
}

async fn forward_profile_request(
    app: String,
    profile_id: String,
    tail: String,
    method: Method,
    headers: HeaderMap,
    uri: Uri,
    body: Bytes,
) -> Result<Response, String> {
    let data = load_data()?;
    let launch = data
        .launch_profiles
        .iter()
        .find(|p| p.id == profile_id && p.app.as_str() == app)
        .ok_or_else(|| format!("未找到启动配置 {app}/{profile_id}"))?;
    let provider = data
        .provider_profiles
        .iter()
        .find(|p| p.id == launch.provider_profile_id && p.enabled)
        .ok_or_else(|| "provider profile 不存在或未启用".to_string())?;

    let query = uri.query().map(|q| format!("?{q}")).unwrap_or_default();
    let url = format!(
        "{}/{}{}",
        provider.base_url.trim_end_matches('/'),
        tail.trim_start_matches('/'),
        query
    );
    let client = reqwest::Client::new();
    let req_method = reqwest::Method::from_bytes(method.as_str().as_bytes())
        .map_err(|e| format!("请求方法无效: {e}"))?;
    let mut request = client.request(req_method, url).body(body.to_vec());
    for (name, value) in headers.iter() {
        let key = name.as_str().to_ascii_lowercase();
        if key == "host" || key == "content-length" {
            continue;
        }
        request = request.header(name.as_str(), value);
    }
    for (name, value) in provider.headers.iter() {
        request = request.header(name, value);
    }
    if let Some(secret) = resolve_secret(&provider.secret_ref) {
        request = request.bearer_auth(secret);
    }
    let upstream = request
        .send()
        .await
        .map_err(|e| format!("转发到 provider 失败: {e}"))?;
    let status = StatusCode::from_u16(upstream.status().as_u16())
        .map_err(|e| format!("上游状态码无效: {e}"))?;
    let mut builder = Response::builder().status(status);
    for (name, value) in upstream.headers().iter() {
        let key = name.as_str().to_ascii_lowercase();
        if key == "content-length" || key == "transfer-encoding" || key == "connection" {
            continue;
        }
        builder = builder.header(name, value);
    }
    let bytes = upstream
        .bytes()
        .await
        .map_err(|e| format!("读取上游响应失败: {e}"))?;
    builder
        .body(axum::body::Body::from(bytes))
        .map_err(|e| format!("构造代理响应失败: {e}"))
}

fn resolve_secret(secret_ref: &str) -> Option<String> {
    let trimmed = secret_ref.trim();
    if trimmed.starts_with("${") && trimmed.ends_with('}') {
        let key = &trimmed[2..trimmed.len() - 1];
        return std::env::var(key).ok().filter(|v| !v.is_empty());
    }
    if let Some(key) = trimmed.strip_prefix("env:") {
        return std::env::var(key).ok().filter(|v| !v.is_empty());
    }
    if let Some(rest) = trimmed.strip_prefix("keychain:") {
        return read_keychain_secret(rest);
    }
    None
}

fn read_keychain_secret(spec: &str) -> Option<String> {
    let (service, account) = spec.split_once(':')?;
    if service.trim().is_empty() || account.trim().is_empty() {
        return None;
    }

    #[cfg(target_os = "macos")]
    {
        let output = Command::new("security")
            .args(["find-generic-password", "-s", service, "-a", account, "-w"])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        return String::from_utf8(output.stdout)
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
    }

    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[cfg(target_os = "macos")]
use window_vibrancy::{apply_vibrancy, NSVisualEffectMaterial};

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_log::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(LightState::default())
        .invoke_handler(tauri::generate_handler![
            get_light_state,
            save_provider_profile,
            delete_provider_profile,
            save_launch_profile,
            delete_launch_profile,
            generate_all_launchers,
            save_mcp_server,
            delete_mcp_server,
            save_skill_entry,
            delete_skill_entry,
            generate_launcher,
            start_profile_proxy,
            stop_profile_proxy
        ])
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                #[cfg(target_os = "macos")]
                {
                    let _ = apply_vibrancy(&window, NSVisualEffectMaterial::Sidebar, None, None);
                }

                let _ = window.show();
                let _ = window.set_focus();
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running cc-switch-light");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_data_contains_two_apps() {
        let data = LightData::default();
        assert_eq!(data.version, 1);
        assert!(data.provider_profiles.iter().any(|p| p.app == AppId::Claude));
        assert!(data.provider_profiles.iter().any(|p| p.app == AppId::Codex));
    }

    #[test]
    fn shell_escape_handles_single_quotes() {
        assert_eq!(shell_escape("a'b"), "a'\"'\"'b");
    }

    #[test]
    fn env_secret_ref_resolves_from_environment() {
        std::env::set_var("CC_SWITCH_LIGHT_TEST_SECRET", "secret");
        assert_eq!(
            resolve_secret("${CC_SWITCH_LIGHT_TEST_SECRET}").as_deref(),
            Some("secret")
        );
        std::env::remove_var("CC_SWITCH_LIGHT_TEST_SECRET");
    }
}
