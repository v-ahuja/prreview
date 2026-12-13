import SwiftUI
import AppKit
import WebKit
import PRReviewCore

struct NativeText: NSViewRepresentable {
    @Binding var text: String
    var editable = false
    var code = false
    var onAsk: ((String, Int, Int) -> Void)?
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView(); scroll.hasVerticalScroller = true; scroll.drawsBackground = false
        let view = SelectionTextView(); view.isEditable = editable; view.isRichText = false; view.isSelectable = true
        view.drawsBackground = false; view.textContainerInset = NSSize(width: 6, height: 4)
        view.font = code ? .monospacedSystemFont(ofSize: 12, weight: .regular) : .systemFont(ofSize: 14)
        view.isVerticallyResizable = true; view.isHorizontallyResizable = false; view.autoresizingMask = [.width]
        view.textContainer?.widthTracksTextView = true; view.delegate = context.coordinator
        view.onAsk = onAsk; scroll.documentView = view; view.string = text
        return scroll
    }
    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let view = scroll.documentView as? SelectionTextView else { return }
        view.isEditable = editable; view.onAsk = onAsk
        if view.string != text { let selection = view.selectedRange(); view.string = text; view.setSelectedRange(NSRange(location: min(selection.location, (text as NSString).length), length: 0)) }
    }
    final class Coordinator: NSObject, NSTextViewDelegate {
        var parent: NativeText
        init(_ parent: NativeText) { self.parent = parent }
        func textDidChange(_ notification: Notification) { if let view = notification.object as? NSTextView { parent.text = view.string } }
    }
}
final class SelectionTextView: NSTextView {
    var onAsk: ((String, Int, Int) -> Void)?
    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = super.menu(for: event) ?? NSMenu()
        if selectedRange().length > 0, onAsk != nil {
            menu.addItem(.separator()); let item = NSMenuItem(title: "Ask AI about selection", action: #selector(askSelection), keyEquivalent: ""); item.target = self; menu.addItem(item)
        }
        return menu
    }
    @objc func askSelection() {
        let range = selectedRange(), source = string as NSString
        guard range.length > 0, NSMaxRange(range) <= source.length else { return }
        let first = source.substring(to: range.location).components(separatedBy: "\n").count
        let last = source.substring(to: NSMaxRange(range)).components(separatedBy: "\n").count
        onAsk?(source.substring(with: range), first, last)
    }
}
struct RichMarkdown: NSViewRepresentable {
    let source: String
    let repository: [String: String]
    var onAsk: (String) -> Void
    var onAskObject: ((String, Data) -> Void)? = nil
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration(); configuration.websiteDataStore = .nonPersistent()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let view = SelectionWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator; view.onAsk = onAsk; view.onAskObject = onAskObject
        if let root = Bundle.module.url(forResource: "Resources", withExtension: nil)?.appendingPathComponent("Markdown"),
           FileManager.default.fileExists(atPath: root.appendingPathComponent("index.html").path) {
            view.loadFileURL(root.appendingPathComponent("index.html"), allowingReadAccessTo: root)
        } else { view.loadHTMLString("<p>Build the shared Markdown resources with npm run build:native.</p>", baseURL: nil) }
        return view
    }
    func updateNSView(_ view: WKWebView, context: Context) {
        context.coordinator.parent = self; (view as? SelectionWebView)?.onAsk = onAsk
        (view as? SelectionWebView)?.onAskObject = onAskObject
        context.coordinator.render(view)
    }
    final class Coordinator: NSObject, WKNavigationDelegate {
        var parent: RichMarkdown
        private var lastSource = ""
        init(_ parent: RichMarkdown) { self.parent = parent }
        func render(_ view: WKWebView) {
            guard !view.isLoading else { return }
            let payload: [Any] = [parent.source, parent.repository]
            guard let data = try? JSONSerialization.data(withJSONObject: payload), let json = String(data: data, encoding: .utf8) else { return }
            if lastSource == json { return }; lastSource = json
            view.evaluateJavaScript("window.renderMarkdown(...\(json))") { _, error in if error != nil { self.lastSource = "" } }
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { lastSource = ""; render(webView) }
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            if navigationAction.navigationType == .linkActivated {
                if let url = navigationAction.request.url, ["https", "mailto"].contains(url.scheme ?? "") { NSWorkspace.shared.open(url) }
                decisionHandler(.cancel); return
            }
            // Only the initial bundled file is a navigable document. Remote
            // Markdown cannot turn this view into a browser or load credentials.
            decisionHandler(navigationAction.request.url?.isFileURL == true && navigationAction.targetFrame?.isMainFrame != false ? .allow : .cancel)
        }
    }
}
final class SelectionWebView: WKWebView {
    var onAskObject: ((String, Data) -> Void)?
    var onAsk: ((String) -> Void)?
    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = super.menu(for: event) ?? NSMenu()
        menu.addItem(.separator()); let item = NSMenuItem(title: "Ask AI about selection", action: #selector(askSelection), keyEquivalent: ""); item.target = self; menu.addItem(item)
        let object = NSMenuItem(title:"Attach diagram or image to AI",action:#selector(askObject),keyEquivalent:"");object.target=self;menu.addItem(object)
        return menu
    }
    @objc func askObject() {
        evaluateJavaScript("window.selectedObject()") { value,_ in
            guard let value=value as? [String:Any],let x=value["x"] as? Double,let y=value["y"] as? Double,let width=value["width"] as? Double,let height=value["height"] as? Double,width>0,height>0,width<8000,height<8000 else{return}
            let configuration=WKSnapshotConfiguration();configuration.rect=NSRect(x:max(0,x),y:max(0,y),width:min(width,self.bounds.width),height:min(height,self.bounds.height));configuration.snapshotWidth=1200
            self.takeSnapshot(with:configuration){image,_ in
                guard let image,let tiff=image.tiffRepresentation,let bitmap=NSBitmapImageRep(data:tiff),let png=bitmap.representation(using:.png,properties:[:]),png.count<=2_000_000 else{return}
                self.onAskObject?(value["text"] as? String ?? "Selected diagram",png)
            }
        }
    }
    @objc func askSelection() {
        evaluateJavaScript("window.getSelection()?.toString() || ''") { value, _ in
            if let text = value as? String, !text.isEmpty { self.onAsk?(text) }
        }
    }
}
struct MarkdownBlock: View {
    @EnvironmentObject var app: AppModel
    let source: String
    var revision: String? = nil
    @State private var raw = false
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Toggle("Markdown source", isOn: $raw).toggleStyle(.button).controlSize(.small)
                Spacer()
                Button("Copy source") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(source, forType: .string) }.controlSize(.small)
            }
            if raw { NativeText(text: .constant(source), onAsk: { text, _, _ in ask(text) }).frame(minHeight: 130, maxHeight: 360) }
            else { RichMarkdown(source: source, repository: ["owner": app.selectedPull?.owner ?? "", "repo": app.selectedPull?.repo ?? "", "revision": revision ?? app.workspace?.pull.head.sha ?? "HEAD"], onAsk: ask, onAskObject:{text,data in
                var context=SelectionContext(text:text,sourceMarkdown:source,url:app.selectedPull?.url.absoluteString ?? "",revision:revision ?? app.workspace?.pull.head.sha ?? "")
                context.image=data;context.imageType="png";app.addSelection(context)
            }).frame(minHeight: 160, idealHeight: 240, maxHeight: 500) }
        }
    }
    private func ask(_ text: String) {
        app.addSelection(SelectionContext(text: text, sourceMarkdown: source, url: app.selectedPull?.url.absoluteString ?? "", revision: revision ?? app.workspace?.pull.head.sha ?? ""))
    }
}
struct MarkdownComposer: View {
    @EnvironmentObject var app: AppModel
    @Binding var text: String
    @State private var preview = false
    var body: some View {
        VStack(alignment: .leading) {
            Picker("Compose", selection: $preview) { Text("Write").tag(false); Text("Preview").tag(true) }.pickerStyle(.segmented).frame(width: 160)
            if preview { MarkdownBlock(source: text) }
            else { NativeText(text: $text, editable: true, onAsk: { selection, _, _ in
                app.addSelection(SelectionContext(text: selection, sourceMarkdown: text, url: app.selectedPull?.url.absoluteString ?? "", revision: app.workspace?.pull.head.sha ?? ""))
            }).frame(minHeight: 100, idealHeight: 140, maxHeight: 300).overlay(RoundedRectangle(cornerRadius: 6).stroke(.quaternary)) }
        }
    }
}
