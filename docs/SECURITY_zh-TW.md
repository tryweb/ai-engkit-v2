# 安全政策

[English](../SECURITY.md) | 繁體中文

本文檔說明 AI-EngKit 專案的安全考量、風險評估及最佳實踐。

## 目錄

- [安全架構](#安全架構)
- [風險評估矩陣](#風險評估矩陣)
- [資料存取範圍](#資料存取範圍)
- [安全最佳實踐](#安全最佳實踐)
- [漏洞回報流程](#漏洞回報流程)
- [安全設定檢查清單](#安全設定檢查清單)

## 安全架構

### 系統權限架構

```mermaid
graph TB
    subgraph "主機 (Host)"
        DOCKER["/var/run/docker.sock"]
        HOST_CREDS["~/.gitconfig / ~/.git-credentials<br/>~/.ssh/ / ~/.config/gh/"]
    end

    subgraph "容器 (Container) - devuser"
        C_DOCKER["/var/run/docker.sock<br/>(可存取)"]
        C_SSH["~/.ssh/<br/>(named volume ssh-keys-v2)"]
        C_GIT["~/.gitconfig / ~/.git-credentials<br/>(named volume git-config-v2)"]
        C_GH["~/.config/gh/<br/>(named volume gh-config-v2)"]
        C_WS["workspace-v2"]
        C_DATA["opencode-data-v2"]
        C_CONFIG["opencode-config-v2"]
    end

    DOCKER -->|"掛載"| C_DOCKER
    HOST_CREDS -.->|"不掛載（隔離）"| C_SSH
    HOST_CREDS -.->|"不掛載（隔離）"| C_GIT
    HOST_CREDS -.->|"不掛載（隔離）"| C_GH

    style DOCKER fill:#ffcccc
    style C_DOCKER fill:#ffcccc
    style HOST_CREDS fill:#ccffcc
    style C_SSH fill:#e8f5e9
    style C_GIT fill:#e8f5e9
    style C_GH fill:#e8f5e9
```

> **設計重點**：預設不會直接掛載主機 SSH、Git 或 GitHub CLI 認證；V2 使用獨立的 named volume（`ssh-keys-v2`、`git-config-v2`、`gh-config-v2`）。但 Docker socket 提供對主機 Docker daemon 的高權限存取，遭入侵的容器可能藉此取得主機檔案；這不是安全沙箱。Workspace 也可設定成主機 bind mount，Admin 另有主機設定檔掛載。

### 安全威脅模型

```mermaid
graph LR
    subgraph "威脅來源"
        EXT["外部網路"]
        CONT["容器內程序"]
        IMG["第三方映像檔"]
    end

    subgraph "保護目標"
        HOST["主機系統"]
        CREDS["認證資訊"]
        DATA["開發資料"]
        DOCKER["Docker 守護程序"]
    end

    EXT -->|"網路存取"| CONT
    CONT -->|"可能逃逸"| HOST
    CONT -->|"直接存取"| CREDS
    CONT -->|"讀寫"| DATA
    CONT -->|"套件安裝"| IMG
    CONT -->|"API 呼叫"| DOCKER

    style EXT fill:#ffcc99
    style HOST fill:#99ffcc
    style CREDS fill:#ff9999
```

## 風險評估矩陣

| 風險項目 | 嚴重性 | 可能性 | 風險等級 | 緩解措施 |
|---------|--------|--------|---------|---------|
| Docker socket 存取 | 高 | 中 | 🔴 高 | 僅在信任環境使用 |
| SSH 金鑰存取 | 高 | 低 | 🟡 中 | 容器使用獨立 named volume `ssh-keys-v2`（預設不直接掛載主機金鑰） |
| Git credential 洩漏 | 中 | 低 | 🟡 中 | 容器使用獨立 named volume（不與主機共用），降低雙向洩漏風險 |
| 容器逃逸 | 高 | 低 | 🟡 中 | 使用官方映像 + 定期更新 |
| 供應鏈攻擊 | 高 | 低 | 🟡 中 | 鎖定版本 + 漏洞掃描 |
| 預設密碼未更改 | 中 | 高 | 🟡 中 | 啟動時提醒修改 |

## 資料存取範圍

### 跨邊界共享資源（host bind mount）

| 路徑 | 掛載模式 | 說明 | 風險等級 |
|------|----------|------|---------|
| `/var/run/docker.sock` | 讀寫 | Docker API；可用於建立具主機存取權的容器 | 🔴 高 |
| Workspace 與 Admin 設定檔 | 依 Compose 設定 | Workspace 可選主機路徑；Admin 掛載安裝目錄中的操作檔案 | 🔴 高 |

### 容器內獨立認證 volume（不從主機掛載）

| Volume 名稱 | 容器路徑 | 對應的 symlink | 說明 | 風險等級（容器被入侵時） |
|------|----------|------|---------|---------|
| `ssh-keys-v2` | `~/.ssh/` | — | SSH 金鑰 | 🔴 高 |
| `git-config-v2` | `~/.config/git/` | `~/.gitconfig`、`~/.git-credentials` | Git 認證資料 | 🔴 高 |
| `gh-config-v2` | `~/.config/gh/` | — | GitHub CLI 認證 | 🟡 中 |

### 容器內部資料卷

```mermaid
graph TB
    subgraph "Docker Volumes（容器重啟後保留）"
        VOL_DATA["opencode-data-v2<br/>對話記錄、資料庫"]
        VOL_CONFIG["opencode-config-v2<br/>設定檔、插件"]
        VOL_CACHE["opencode-cache-v2<br/>模型快取"]
        VOL_CHAMBER["openchamber-data-v2<br/>主題、設定"]
        VOL_WS["workspace-v2<br/>專案檔案"]
    end

    subgraph "主機目錄（若使用 bind mount）"
        HOST_WS["自訂絕對路徑"]
    end

    HOST_WS -.->|"可選"| VOL_WS

    style VOL_DATA fill:#e6f3ff
    style VOL_CONFIG fill:#e6f3ff
    style VOL_WS fill:#fff2e6
```

## 安全最佳實踐

### 1. 密碼設定

```bash
# 在既有 .env 中修改，而不是覆寫整個檔案：
# OPENCODE_SERVER_PASSWORD=您的強密碼
# OPENCHAMBER_UI_PASSWORD=您的強密碼
# ADMIN_PASSWORD=您的強密碼
# 儲存後執行 make up，讓 Compose 重新讀取設定。
```

**密碼要求：**
- 長度至少 12 字元
- 包含大小寫字母、數字、特殊符號
- 不要使用常見密碼或個人資料

### 2. 網路隔離

```yaml
# docker-compose.yml 建議修改
services:
  ai-dev:
    # 移除不必要的埠號對外暴露
    ports:
      - "127.0.0.1:${CHAMBER_V2_PORT:-8002}:3000"  # 僅本機存取
  ai-admin:
    ports:
      - "127.0.0.1:${ADMIN_V2_PORT:-8082}:8080"  # 僅本機存取
```

### 3. SSH 金鑰管理

```mermaid
flowchart LR
    A["建立專用金鑰"] --> B["加入 SSH config"]
    B --> C["測試連線"]
    C --> D["使用金鑰"]
    D --> E["定期輪換"]

    subgraph "最佳實踐"
        F["使用 ssh-agent"]
        G["設定金鑰過期時間"]
        H["啟用雙因素認證"]
    end

    D --> F
    D --> G
    D --> H

    style A fill:#e6ffe6
    style E fill:#ffe6e6
```

### 4. Docker 安全

```bash
# 檢查容器權限
docker inspect ai-engkit-v2 --format '{{.HostConfig.Privileged}}'
# 應該輸出 false

# 檢查能力設定
docker inspect ai-engkit-v2 --format '{{.HostConfig.CapAdd}}'
# 應該是空的或最小化
```

### 5. 映像檔安全

- 使用官方映像檔（`ubuntu:24.04`）
- CI 已整合 Grype 漏洞掃描
- 定期更新至最新版本

## 漏洞回報流程

```mermaid
sequenceDiagram
    participant R as 回報者
    participant T as 維護者
    participant S as 安全修補

    R->>T: 發現漏洞
    Note over R,T: 請勿公開問題
    T->>T: 評估嚴重性
    alt 嚴重漏洞
        T->>S: 建立私有修補分支
        S->>S: 開發修補
        S->>S: 內部測試
        S->>T: 發布修補版本
        T->>R: 通知修補完成
        T->>R: 公開漏洞資訊
    else 一般問題
        T->>T: 建立公開 Issue
        T->>S: 正常修復流程
    end
```

### 回報方式

1. **安全性漏洞**：請透過以下方式私密回報
   - Email: tryweb@ichiayi.com
   - 主題：`[SECURITY] AI-EngKit 漏洞回報`

2. **一般問題**：使用 GitHub Issues

### 回報內容應包含

- 漏洞描述
- 重現步驟
- 影響範圍
- 建議修補方案（如有）

## 安全設定檢查清單

### 初次部署

- [ ] 變更 `OPENCODE_SERVER_PASSWORD` 預設值
- [ ] 變更 `OPENCHAMBER_UI_PASSWORD` 預設值
- [ ] 設定強健的 `ADMIN_PASSWORD`
- [ ] 確認不需要 SSH 金鑰時，移除相關掛載
- [ ] 評估是否需要 Docker socket 存取
- [ ] 設定防火牆限制存取來源

### 定期檢查

- [ ] 每月更新映像檔版本
- [ ] 檢查依賴套件漏洞
- [ ] 審查存取日誌
- [ ] 輪換密碼和金鑰

### 開發環境 vs 生產環境

| 項目 | 開發環境 | 生產環境 |
|------|---------|---------|
| Docker socket | 可啟用 | 應禁用 |
| SSH 金鑰 | 可掛載 | 不建議 |
| 埠號綁定 | 0.0.0.0 | 127.0.0.1 |
| 預設密碼 | 可接受 | 必須修改 |
| 日誌級別 | DEBUG | WARN/ERROR |

## 版本管理與 CVE 追蹤

### 來源：Dockerfile

所有可執行元件的版本都是 **`Dockerfile` 的 `ARG` 宣告** 為唯一來源（single source of truth）：

- `DOCKER_VERSION` / `COMPOSE_VERSION` / `BUILDX_VERSION`
- `OPENCODE_CLI_VERSION` / `OPENCHAMBER_VERSION` / `GLAB_VERSION` / `GH_VERSION` / `MARKSMAN_VERSION`
- `PLAYWRIGHT_VERSION` / `PLAYWRIGHT_MCP_VERSION`
- V2 不載入 `oh-my-openagent`，也沒有 `OH_MY_OPENAGENT_VERSION` pin
- `UPGRADE_PACKAGES=true`（build 時 `apt-get upgrade`）

> 本文件**不再**硬編碼版本表 — 任何列出特定版本號的段落都會在 CI 升版後過時。

### 自動化更新流程

版本監控與升級由 `.github/workflows/dependency-update.yml` **每週日 21:30 UTC** 自動執行：

1. 對比 `Dockerfile` pinned 與上游 GitHub Release / npm registry
2. 對比 `lean-ctx` snapshot 與當前 latest
3. 對比 `ubuntu:24.04` base image 內 apt 套件 snapshot
4. 跑 build + test + Grype 掃描（與上一個 stable release 做 critical CVE delta）
5. 依決策樹自動動作：
   - Dockerfile 變更 + 全過 → 開 PR（人工 review 破壞性變更）
   - 只 latest / apt 變更 + 全過 → 自動 release（push GHCR + tag + GitHub Release）
   - 自上次 release 以來存在未釋出的非 chore/docs commit → 跳過 auto-release 並開 issue（避免把人類 commit 打包成 dependency-only patch release）
   - 任一失敗 → 開 issue

> Grype 的 GitHub Security tab 結果由 CI 的 `scan-v2` job（`ci.yml`，category `sca-grype-v2`）統一上傳；`dependency-update.yml` 只做 critical CVE delta gate，不上傳 SARIF，避免同一批弱點被重複計數。

### 版本更新流程

```mermaid
flowchart TD
    A[收到 CVE 通知 / daily cron] --> B{嚴重性}
    B -->|Critical| C[立即處理]
    B -->|High| D[排入 sprint]
    B -->|Medium/Low| E[定期檢視]

    C --> F[更新 Dockerfile ARG]
    D --> F
    F --> G[CI build + test + scan]
    G --> H{通過?}
    H -->|是| I[PR / auto-release]
    H -->|否| J[問題排查]
    J --> F
    I --> K[合併至 main]

    style C fill:#ff9999
    style D fill:#ffcc99
    style E fill:#ccff99
```

### 手動更新檢查命令

```bash
# 檢查 Docker CLI 最新版本
curl -s https://api.github.com/repos/moby/moby/releases/latest | jq -r '.tag_name'

# 檢查 Docker Compose 最新版本
curl -s https://api.github.com/repos/docker/compose/releases/latest | jq -r '.tag_name'

# 檢查 Ubuntu 套件更新
apt-get update && apt-get list --upgradable

# 執行漏洞掃描
grype ghcr.io/tryweb/ai-engkit-v2:latest
```

### 上游阻擋弱點（Deferred Vulnerabilities）

依賴上游重新打包才能修復、本專案無法直接處理的弱點（例如 bundled binary
內建的 runtime），以 `won't fix` dismiss 後登記於
[DEFERRED_VULNERABILITIES.md](./DEFERRED_VULNERABILITIES.md)：

- 每條記錄含解除條件（resolution condition），並在 release / check-updates 流程中驗證收斂
- CI 每次 build 重跑 Grype 掃描；上游修復後 alert 自動轉 `fixed`，條目移入 Resolved 區段
- 可 pin 的依賴與 OS 套件**不進 register**——分別由 `check-versions.sh` 與 `UPGRADE_PACKAGES` 追蹤

### 待處理事項

技術債務、安全改進、功能請求統一在 [GitHub Issues](https://github.com/tryweb/ai-engkit-v2/issues) 追蹤與管理；安全漏洞請依上方流程私下回報，不要公開張貼。

---

## 相關資源

- [Docker 安全最佳實踐](https://docs.docker.com/engine/security/)
- [OWASP 容器安全](https://owasp.org/www-project-container-security/)
- [Ubuntu 安全指南](https://ubuntu.com/security)
- [GitHub Security Advisories](https://github.com/advisories)

---

> ⚠️ **重要提醒**：本專案設計用於受信任的開發環境。在不受信任的網路環境中使用前，請務必審慎評估安全風險。
