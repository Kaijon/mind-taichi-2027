# 太極小俠：靈竹島修復計畫

多人入口位於 /multiplayer/，原首頁有加入連結。教練使用郵件登入連結或驗證碼登入開房，孩子以匿名登入取得獨立身分並輸入房間碼。教練分隊、設定出席與本回合任務後開關。孩子提交練習心得，教練通過驗收後，小隊共同竹橋增加橋板。

[多人版房間總覽](https://multiplayer.taichi-bootcamp-multiplayer.pages.dev/multiplayer/dashboard/)

Supabase 專案為 TaichiBootcamp（hjqhmcgeloamyiewkzvv），Cloudflare Pages 專案為 taichi-bootcamp-multiplayer，預覽分支為 multiplayer。

## 本機啟動

需要 Node.js 24 與執行中的 Docker。

1. 執行 npm ci。
2. 執行 npx supabase start，首次會下載本機服務。
3. 執行 node scripts/build-local.mjs，從本機服務取得公開設定並建置。
4. 執行 python3 -m http.server 3000 --directory dist。
5. 開啟 http://localhost:3000/multiplayer/。本機教練驗證碼郵件可在 Supabase start 顯示的 Mailpit 網址讀取。

不同瀏覽器或不同瀏覽器設定檔代表不同玩家。匿名孩子的登入身分保存在該瀏覽器，回到同一裝置可恢復場次。換裝置需另行設計身分恢復流程。手機連本機伺服器時，公開設定的 Supabase URL 也必須能從手機連到。

## 雲端設定

在你的 Supabase 專案啟用 Anonymous Sign-Ins。將 migrations 下的 SQL 套用到測試專案。已啟用匿名登入，教練使用具名郵件帳號建立自己管理的房間。雲端支援預設 magic link。若使用自訂 SMTP，範本可參考 templates/login.html 加入 {{ .Token }}，改用驗證碼登入。Supabase 免費預設郵件服務不允許修改範本，且只寄送至專案組織成員地址，對其他教練寄信前需設定自訂 SMTP。

Cloudflare Pages 建置指令為 npm run build，輸出目錄為 dist。設定公開環境變數 SUPABASE_URL 與 SUPABASE_PUBLISHABLE_KEY。前端使用公開 publishable key，所有讀寫受資料庫權限與後端函式限制。私密金鑰不得放入前端建置設定。

已設定 Auth Site URL 為測試站的 /multiplayer/，並允許該 Pages 專案的預覽子網域回呼。

重發預覽可執行 npm run build，再執行 npx wrangler pages deploy dist --project-name taichi-bootcamp-multiplayer --branch multiplayer。

每回合出席名單開關後鎖定，離線不影響目標人數。未出席隊員可先取消勾選。每個房間提供一回合，下一場建立新房間。

## 驗證

npm run test:integration 需要執行中的本機 Supabase，可驗證 21 位登入玩家、同時提交與驗收、私人頻道及跨房隔離。npm run test:browser 需要本機 Supabase、已建置的網站、3000 埠 HTTP 伺服器，以及 Playwright Chromium。測試透過 Mailpit 取得測試教練的 OTP，使用三個獨立瀏覽器環境驗證完整操作與恢復。Linux 系統需安裝 Playwright 所需共享函式庫。

npm test 在 PGlite PostgreSQL 引擎中執行同一份 migration（略過 Realtime publication 設定），以受限 authenticated 角色驗證 21 人分三隊、權限隔離、暫停、退回重送、重複核准與唯一獎勵。此測試涵蓋資料庫規則，完整登入與同步由上述整合及瀏覽器測試驗證。營隊真人試玩仍需教練安排。

進度與未驗收項目記在 MULTIPLAYER-PLAN.md。

繁中字型使用 Noto Sans TC Variable，建置時連同授權檔複製到網站內，無需外部字型服務。

## 雲端自動化驗證

設定 TAICHI_TEST_PROJECT_REF=hjqhmcgeloamyiewkzvv 與 TAICHI_TEST_BASE_URL=https://multiplayer.taichi-bootcamp-multiplayer.pages.dev 後，執行 npm run test:integration 或 npm run test:browser。需先完成 Supabase CLI 授權。測試程式在記憶體中取得所選專案金鑰，建立測試帳號與房間，保留資料供檢查。

雲端瀏覽器測試使用管理 API 產生 magic link 驗證登入回呼，不寄送外部郵件。實際收信由教練試玩驗證。

## 房間總覽與帳號

遊戲首頁的「我的房間」會顯示目前登入身分建立或加入過的房間，包含已開始及已結束的場次。教練可按「管理房間」，學員可按「進入房間」。房間內的頁首與頁尾皆可返回房間總覽。清單由資料庫的 RLS 權限篩選，重新登入相同 Email 後可找回教練房間。

教練在「教練帳號・註冊／登入」輸入 Email，首次完成郵件驗證即建立遊戲帳號，之後使用相同 Email 登入。學員輸入暱稱與房間碼加入時會建立此瀏覽器的匿名身分。預設郵件服務的組織成員收件限制仍適用，外部教練需先配置自訂 SMTP。

點擊頁首「太極小俠」可返回專案根目錄的 index.html 原始首頁；「房間總覽」按鈕則開啟多人房間清單。網址的 #dashboard 也會直接開啟總覽，重新整理時維持總覽；重新進入房間後會恢復該房間的重新整理行為。

房間總覽現在使用獨立的 /multiplayer/dashboard/ 頁面，主標題為「房間總覽」。舊 /multiplayer/#dashboard 網址及同一分頁的 hash 變更會導向此頁，頁首品牌連結直接使用原生頁面導航。npm run test:navigation 可單獨驗證這些路徑，避免為每次導覽測試建立大量匿名學員。

原始 index.html 現在包含「我的多人房間」清單，使用與多人頁相同的登入身分及 RLS 查詢。點選清單中的管理／進入房間會使用 ?room=房間UUID 連結開啟既有場次，無需依賴本機最後房間紀錄。未登入時，首頁會引導登入原本建立房間的教練 Email。

## 登入結果與連結失效

多人頁會顯示目前的「教練已登入 · Email」、「尚未登入教練帳號」或學員身分。若回呼包含 otp_expired，頁面會顯示這次連結失效，提供重新登入入口，並清除網址中的錯誤片段。成功寄出新郵件尚不代表已登入，需開啟最新登入連結或完成驗證碼驗證。既有有效登入不會因點擊過期連結而被登出。

npm run test:auth-feedback 使用測試帳號驗證失效連結、未登入狀態、重試入口、成功登入及舊有效登入保留，測試不寄送外部郵件。

## 選手權限、個人 QR Code 與公布欄

原首頁現在需要登入。教練可查看全部選手的個人資料、訓練紀錄及頭像，新增選手、核准驗收與發布／刪除公告；選手只能讀寫自己資料及閱讀公布欄。名冊、進度與頭像由 Supabase RLS 限制存取，不會先將全隊資料下載到選手瀏覽器。`?role=coach`、`?player=姓名` 與 `?athlete=ID` 都不會授予權限。

教練使用現有 Email 登入後，從首頁下拉選單選擇選手，再按「個人 QR Code」或「專屬連結」。每個入口帶有隨機個人登入碼，選手掃碼後按「選手登入」，即可綁定當前登入身分。亦可在登入畫面手動輸入該碼。這是兒童用的登入憑證，請只交給本人或家長；同一碼可供同一選手在其他裝置登入。已登入另一位選手時，必須先登出才可切換身分。選手無法取得他人的登入碼。

「教練・選手登入與資料管理」可重設目前選手登入碼，舊 QR、登入碼及已綁定身分隨即失去資料庫存取權。仍開啟的頁面在更新時會返回登入入口。新紀錄會顯示雲端儲存狀態；跨裝置修改採版本檢查，遇到衝突需重新整理，避免默默覆蓋其他裝置。

舊版 localStorage 資料不會自動公開或刪除。教練可在原裝置點「匯入此瀏覽器舊紀錄」，只匯入雲端尚無紀錄的選手。匯入不會覆蓋雲端已有紀錄。新資料與頭像以選手為單位存到雲端，登出後清除頁面記憶體。

教練角色由管理員在 `private.camp_coaches` 明確授予；一般 Email 登入不會成為教練。遷移已授權原有教練。新增教練時，管理員先確認 Auth 使用者 UUID，再在 Supabase SQL Editor 執行：

```sql
insert into private.camp_coaches(user_id) values ('已確認的 Auth 使用者 UUID');
```

`npm test` 包含資料庫的角色、名冊隔離、登入碼重設、公告讀寫及版本衝突測試。`node tests/access-browser.mjs` 使用 `tests/settings.mjs` 的遠端測試環境變數，建立獨立測試帳號驗證教練與兩位選手的瀏覽器流程，結束後清除測試帳號與公告；不會改動原有 21 位選手。
