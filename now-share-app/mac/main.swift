// Native macOS window for the now-share control panel. It loads the same host page as the browser,
// and starts the now-share server if it is not already running.
import AppKit
import WebKit

let origin = "http://127.0.0.1:7789"
// Written into Info.plist by build.sh.
let supportDir = FileManager.default.homeDirectoryForCurrentUser.path + "/Library/Application Support/now-share"
let serverDir = supportDir + "/app" // installed there by build.sh, so ~/Documents is never touched
let dataDir = supportDir + "/data"
let nodePath = Bundle.main.object(forInfoDictionaryKey: "NowShareNode") as? String ?? "/usr/local/bin/node"

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate {
    var window: NSWindow!
    var web: WKWebView!
    var server: Process?
    let heart = HeartRateReader()
    var heartItem: NSMenuItem?
    var heartStatus: NSMenuItem?
    var lastHeartSent = Date.distantPast

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = buildMenu()
        web = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        web.navigationDelegate = self
        web.uiDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 460, height: 900),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "分享控制台"
        window.minSize = NSSize(width: 360, height: 480)
        window.contentView = web
        window.center()
        window.setFrameAutosaveName("panel")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        heart.onStatus = { [weak self] text in self?.heartStatus?.title = text }
        heart.onReading = { [weak self] values in self?.upload(values) }
        if UserDefaults.standard.bool(forKey: "heartOn") { heart.start() }
        connect()
    }

    func isServerUp() -> Bool {
        var up = false
        let done = DispatchSemaphore(value: 0)
        var request = URLRequest(url: URL(string: origin + "/host")!)
        request.timeoutInterval = 1.5
        URLSession.shared.dataTask(with: request) { _, response, _ in
            up = response != nil // 401 without a key still means the server is there
            done.signal()
        }.resume()
        done.wait()
        return up
    }

    func startServer() throws {
        try FileManager.default.createDirectory(atPath: dataDir, withIntermediateDirectories: true)
        let log = dataDir + "/server.log"
        FileManager.default.createFile(atPath: log, contents: nil, attributes: [.posixPermissions: 0o600])
        let process = Process()
        process.executableURL = URL(fileURLWithPath: nodePath)
        process.arguments = ["server.mjs"]
        process.currentDirectoryURL = URL(fileURLWithPath: serverDir)
        let handle = FileHandle(forWritingAtPath: log)
        process.standardOutput = handle
        process.standardError = handle
        try process.run()
        server = process
    }

    func hostKey() -> String? {
        guard let data = FileManager.default.contents(atPath: dataDir + "/config.json"),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return json["hostKey"] as? String
    }

    func connect() {
        DispatchQueue.global().async {
            var failure: String?
            if !self.isServerUp() {
                do { try self.startServer() } catch { failure = error.localizedDescription }
                let deadline = Date().addingTimeInterval(15)
                while failure == nil && !self.isServerUp() && Date() < deadline { Thread.sleep(forTimeInterval: 0.3) }
            }
            let ok = failure == nil && self.isServerUp()
            DispatchQueue.main.async {
                if ok, let key = self.hostKey(),
                   let encoded = key.addingPercentEncoding(withAllowedCharacters: .alphanumerics),
                   let url = URL(string: origin + "/host?key=" + encoded) {
                    self.web.load(URLRequest(url: url))
                } else {
                    self.fail(failure ?? "控制台伺服器沒有啟動。\n資料夾：\(serverDir)")
                }
            }
        }
    }

    func fail(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "分享控制台打不開"
        alert.informativeText = message
        alert.addButton(withTitle: "重試")
        alert.addButton(withTitle: "結束")
        if alert.runModal() == .alertFirstButtonReturn { connect() } else { NSApp.terminate(nil) }
    }

    // Links that leave the panel open in the default browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let scheme = url.scheme, scheme == "http" || scheme == "https" else {
            decisionHandler(.allow)
            return
        }
        if url.host == "127.0.0.1" && url.port == 7789 {
            decisionHandler(.allow)
        } else {
            NSWorkspace.shared.open(url)
            decisionHandler(.cancel)
        }
    }

    // target="_blank" links (看公開頁).
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url, url.scheme == "http" || url.scheme == "https" {
            NSWorkspace.shared.open(url)
        }
        return nil
    }

    // Without an Edit menu, Command-C and Command-V do not reach the page.
    func buildMenu() -> NSMenu {
        let main = NSMenu()
        func submenu(_ title: String, _ items: [(String, Selector, String)]) {
            let holder = NSMenuItem()
            let menu = NSMenu(title: title)
            for (name, action, key) in items { menu.addItem(withTitle: name, action: action, keyEquivalent: key) }
            holder.submenu = menu
            main.addItem(holder)
        }
        submenu("分享控制台", [("結束分享控制台", #selector(NSApplication.terminate(_:)), "q")])
        submenu("編輯", [("復原", Selector(("undo:")), "z"), ("重做", Selector(("redo:")), "Z"),
                        ("剪下", #selector(NSText.cut(_:)), "x"), ("拷貝", #selector(NSText.copy(_:)), "c"),
                        ("貼上", #selector(NSText.paste(_:)), "v"), ("全選", #selector(NSText.selectAll(_:)), "a")])
        submenu("顯示方式", [("重新載入", #selector(reload), "r")])

        let watch = NSMenuItem()
        let watchMenu = NSMenu(title: "手環")
        heartItem = watchMenu.addItem(withTitle: "讀取手環心率廣播", action: #selector(toggleHeart), keyEquivalent: "")
        heartItem?.state = UserDefaults.standard.bool(forKey: "heartOn") ? .on : .off
        watchMenu.addItem(withTitle: "改用別支手環", action: #selector(forgetHeart), keyEquivalent: "")
        watchMenu.addItem(.separator())
        heartStatus = watchMenu.addItem(withTitle: "心率：關閉", action: nil, keyEquivalent: "")
        watch.submenu = watchMenu
        main.addItem(watch)
        submenu("視窗", [("縮到最小", #selector(NSWindow.performMiniaturize(_:)), "m"),
                        ("關閉", #selector(NSWindow.performClose(_:)), "w")])
        return main
    }

    @objc func reload() { connect() }

    @objc func toggleHeart() {
        let on = !UserDefaults.standard.bool(forKey: "heartOn")
        UserDefaults.standard.set(on, forKey: "heartOn")
        heartItem?.state = on ? .on : .off
        if on { heart.start() } else { heart.stop() }
    }

    @objc func forgetHeart() { heart.forget() }

    // Readings go to the local server; whether the public page shows them is the health toggle's job.
    func upload(_ values: [String: Int]) {
        if let rate = values["heartRate"] {
            heartStatus?.title = "心率：\(rate) bpm"
            if Date().timeIntervalSince(lastHeartSent) < 10 { return }
            lastHeartSent = Date()
        }
        guard let key = hostKey(), let body = try? JSONSerialization.data(withJSONObject: values) else { return }
        var request = URLRequest(url: URL(string: origin + "/api/health")!)
        request.httpMethod = "POST"
        request.setValue(key, forHTTPHeaderField: "x-host-key")
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        request.httpBody = body
        URLSession.shared.dataTask(with: request).resume()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    // Stop the server only if this app started it. The server then stops its Piik room.
    func applicationWillTerminate(_ notification: Notification) {
        if let server, server.isRunning { server.terminate() }
    }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
