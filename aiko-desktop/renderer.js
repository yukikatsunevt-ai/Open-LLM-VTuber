const $ = id => document.getElementById(id);
const primary = $("primary");
const progressWrap = $("progress-wrap");

function setState(data) {
  $("status-title").textContent = ({
    welcome: "Welcome to Aiko",
    installing: "Setting up Aiko",
    starting: "Waking up Aiko",
    ready: "Setup complete",
    connected: "Aiko is online",
    stopped: "Aiko has stopped",
    error: "We hit a snag"
  })[data.state] || "Aiko";
  $("status-message").textContent = data.message || "";
  $("dot").className = "dot" + (data.state === "connected" || data.state === "ready" ? " good" : data.state === "error" ? " bad" : "");
  if (data.state === "welcome") {
    primary.disabled = false;
    primary.textContent = "INSTALL AIKO";
    primary.dataset.action = "install";
    progressWrap.style.display = "none";
  } else if (data.state === "error") {
    primary.disabled = false;
    primary.textContent = "TRY AGAIN";
    primary.dataset.action = "install";
  } else if (data.state === "connected") {
    primary.disabled = true;
    primary.textContent = "AIKO IS RUNNING";
    progressWrap.style.display = "none";
  } else {
    primary.disabled = true;
    primary.textContent = data.state === "installing" ? "INSTALLING…" : "STARTING…";
    progressWrap.style.display = "block";
  }
}
primary.addEventListener("click", async () => {
  primary.disabled = true;
  if (primary.dataset.action === "install") await window.aiko.install();
  else await window.aiko.launch();
});
$("docs").addEventListener("click", () => window.aiko.openDocs());
window.aiko.onState(setState);
window.aiko.onProgress(data => {
  progressWrap.style.display = "block";
  $("progress-label").textContent = data.label + (data.percent ? " • " + data.percent + "%" : "");
  $("progress-bar").style.width = (data.percent || 0) + "%";
});
window.aiko.onLog(line => {
  const log = $("log");
  log.textContent += line;
  log.scrollTop = log.scrollHeight;
});
window.aiko.getStatus().then(status => {
  $("version").textContent = "Version " + status.appVersion;
  if (!status.installed) setState({state:"welcome",message:"Install Aiko's AI engine once. After setup, Aiko will start automatically."});
});
