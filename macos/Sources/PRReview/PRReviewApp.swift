import SwiftUI
import AppKit
import PRReviewCore

@main struct PRReviewApp: App {
    @StateObject private var model = AppModel()
    @NSApplicationDelegateAdaptor(AppLifecycle.self) private var lifecycle
    var body: some Scene {
        WindowGroup {
            ReviewRoot().environmentObject(model).frame(minWidth: 1100, minHeight: 740)
                .task { lifecycle.model=model; if !model.service.isEmpty { model.perform { try await model.connect() } } }
                .onOpenURL { url in model.perform { try await model.openLink(url) } }
        }.commands { CommandGroup(after: .newItem) { Button("Refresh PR") { model.perform { try await model.reload() } }.keyboardShortcut("r") } }
        Settings { SettingsView().environmentObject(model).frame(width: 620).padding(24) }
    }
}
struct SettingsView: View {
    @EnvironmentObject var app: AppModel
    var body: some View {
        Form {
            TextField("Sharing API URL", text: $app.service).help("Your deployed Node API or Supabase sharing function URL")
            HStack { TextField("Local generation bridge", text: $app.bridge); Button("Choose…") {
                let panel = NSOpenPanel(); panel.canChooseDirectories = false; panel.allowsMultipleSelection = false
                if panel.runModal() == .OK, let url = panel.url { app.bridge = url.path }
            } }
            Text("Select app/bin/pr-native-bridge.js in your local checkout. Install Node, GitHub CLI and a signed-in Codex or Claude CLI on this Mac.").font(.caption).foregroundStyle(.secondary)
            Picker("Local runner", selection: $app.runner) { Text("Codex").tag("codex"); Text("Claude").tag("claude") }
            TextField("Model (empty uses runner default)", text: $app.model)
            Button("Save settings") { do { try app.configure() } catch { app.error = error.localizedDescription } }
            if app.identity != nil { Button("Sign out") { app.perform { try await app.signOut() } } }
            if let error = app.error { Text(error).foregroundStyle(.red).textSelection(.enabled) }
        }.disabled(app.busy)
    }
}
struct ReviewRoot: View {
    @EnvironmentObject var app: AppModel
    @State private var showSettings = false
    var body: some View {
        VStack(spacing: 0) {
            if let error = app.error { HStack { Image(systemName: "exclamationmark.triangle"); Text(error).textSelection(.enabled); Spacer(); Button("Dismiss") { app.error = nil } }.padding(10).background(.orange.opacity(0.12)) }
            if app.identity == nil {
                VStack(spacing: 20) {
                    Image(systemName: "point.3.connected.trianglepath.dotted").font(.system(size: 48)).foregroundStyle(.tint)
                    Text("PR Review").font(.largeTitle.bold())
                    Text("Review on your Mac. Generate with your AI account. Share with your repository.").foregroundStyle(.secondary)
                    TextField("Sharing API URL", text: $app.service).textFieldStyle(.roundedBorder).frame(width: 460)
                    Button("Sign in with GitHub") { app.signIn() }.buttonStyle(.borderedProminent).disabled(app.pairing != nil)
                    if let pairing = app.pairing { Text("Enter this code in your browser: \(pairing.userCode)").font(.title2.monospaced()).textSelection(.enabled); ProgressView("Waiting for your approval…") }
                    SettingsLink { Text("Configure local generation…") }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                NavigationSplitView {
                    List {
                        Section("Repositories") {
                            ForEach(app.repositories) { repo in
                                Button { app.perform { try await app.loadPulls(repo) } } label: { Label("\(repo.owner)/\(repo.name)", systemImage: "folder") }.buttonStyle(.plain)
                            }
                        }
                    }.navigationTitle("PR Review").navigationSplitViewColumnWidth(min: 170, ideal: 220)
                    .toolbar { SettingsLink { Image(systemName: "gearshape") } }
                } content: {
                    List {
                        ForEach(app.pulls) { pull in
                            Button { app.perform { try await app.open(pull) } } label: {
                                VStack(alignment: .leading, spacing: 6) { Text(pull.title).font(.headline); Text("#\(pull.number) · \(pull.headSha.prefix(8))").font(.caption).foregroundStyle(.secondary) }.padding(.vertical, 5)
                            }.buttonStyle(.plain).listRowBackground(app.selectedPull?.id == pull.id ? Color.accentColor.opacity(0.12) : Color.clear)
                        }
                    }.navigationTitle(app.selectedRepo?.name ?? "Pull requests").navigationSplitViewColumnWidth(min: 190, ideal: 260)
                } detail: {
                    if let workspace = app.workspace {
                        HSplitView {
                            WorkspaceView(workspace: workspace).frame(minWidth: 440)
                            AIInspector().frame(minWidth: 260, idealWidth: 330, maxWidth: 460)
                        }
                    } else if let version = app.selectedVersion { WalkthroughContent(result: version["result"], revision: version["headSha"].string) }
                    else { ContentUnavailableView("Choose a pull request", systemImage: "arrow.triangle.pull", description: Text("Open a repository to load its current GitHub pull requests.")) }
                }.disabled(app.busy)
            }
            if app.busy { ProgressView().progressViewStyle(.linear).padding(.horizontal) }
        }
    }
}

@MainActor final class AppLifecycle: NSObject, NSApplicationDelegate {
    weak var model: AppModel?
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let model else { return .terminateNow }
        Task {
            do { try await model.flush(); sender.reply(toApplicationShouldTerminate:true) }
            catch { model.error="Could not save before quitting: \(error.localizedDescription)"; sender.reply(toApplicationShouldTerminate:false) }
        }
        return .terminateLater
    }
}
