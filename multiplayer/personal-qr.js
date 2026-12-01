import QRCode from "qrcode";

const openButton = document.getElementById("personalQrBtn");
const dialog = document.getElementById("personalQrDialog");
const canvas = document.getElementById("personalQrCanvas");
const download = document.getElementById("downloadPersonalQrBtn");
const status = document.getElementById("personalQrStatus");
let activePlayer;

openButton.addEventListener("click", async () => {
  if (!window.getPlayerShareDetails) return;
  download.disabled = true;
  openButton.disabled = true;
  try { activePlayer = await window.getPlayerShareDetails(); }
  catch (error) { alert("無法取得個人 QR Code：" + error.message); openButton.disabled = false; return; }
  document.getElementById("personalQrName").textContent = activePlayer.name;
  document.getElementById("personalQrLink").href = activePlayer.url;
  document.getElementById("personalQrCode").textContent = new URLSearchParams(new URL(activePlayer.url).hash.slice(1)).get("player_code");
  download.disabled = true;
  canvas.hidden = true;
  status.textContent = "正在產生 QR Code…";
  dialog.showModal();
  try {
    await QRCode.toCanvas(canvas, activePlayer.url, {
      width: 320,
      margin: 4,
      errorCorrectionLevel: "M",
      color: { dark: "#102e27", light: "#ffffff" },
    });
    canvas.hidden = false;
    download.disabled = false;
    status.textContent = "掃描後按「選手登入」，即可進入個人修練室。";
  } catch {
    status.textContent = "QR Code 暫時無法產生，請關閉後重試，或使用下方選手連結。";
  } finally {
    openButton.disabled = false;
  }
});
openButton.disabled = false;

download.addEventListener("click", () => {
  if (download.disabled || !activePlayer) return;
  const image = document.createElement("canvas");
  image.width = 640;
  image.height = 780;
  const ctx = image.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, image.width, image.height);
  ctx.fillStyle = "#17493e";
  ctx.textAlign = "center";
  ctx.font = "bold 28px sans-serif";
  ctx.fillText("太極小俠・個人修練入口", 320, 48, 600);
  ctx.font = "bold 32px sans-serif";
  ctx.fillText(activePlayer.name, 320, 94, 600);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, 0, 110, 640, 640);
  ctx.font = "20px sans-serif";
  ctx.fillText("掃描開啟選手頁面", 320, 765);
  const link = document.createElement("a");
  link.download = activePlayer.name.replace(/[\\/:*?"<>|]/g, "_") + "-個人QR.png";
  link.href = image.toDataURL("image/png");
  link.click();
});
