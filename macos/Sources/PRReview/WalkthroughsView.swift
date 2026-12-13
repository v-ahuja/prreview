import SwiftUI
import PRReviewCore

struct WalkthroughsView: View {
    @EnvironmentObject var app: AppModel
    @State private var scope="full"
    @State private var from=""
    @State private var to=""
    @State private var selectedRun: String?
    @State private var publishing: String?
    @State private var editing: EditableRun?
    private var run: JSONValue? { app.local.runs.first { $0["id"].string == selectedRun } ?? app.local.runs.first }
    var body: some View {
        ScrollView {
            VStack(alignment:.leading,spacing:18) {
                HStack {
                    Picker("Scope",selection:$scope) {
                        Text("Entire PR").tag("full"); Text("Since last completed review").tag("since"); Text("Commit range").tag("range")
                    }
                    Button("Generate locally") { app.perform {try await app.generate(scope:scope,from:from,to:to)} }.buttonStyle(.borderedProminent)
                }
                Text("Uses your installed \(app.runner.capitalized) CLI and saves on this Mac.").font(.caption).foregroundStyle(.secondary)
                if scope=="range",let commits=app.workspace?.commits {
                    Picker("First commit (inclusive)",selection:$from) { Text("Choose first commit").tag(""); ForEach(commits) { Text("\($0.sha.prefix(8)) \($0.commit.message.prefix(70))").tag($0.sha) } }
                    Picker("Last commit (inclusive)",selection:$to) { Text("Choose last commit").tag(""); ForEach(commits) { Text("\($0.sha.prefix(8)) \($0.commit.message.prefix(70))").tag($0.sha) } }
                }
                if scope=="since",app.local.reviewBaseline==nil {Text("Complete a current full-PR walkthrough first to establish your baseline.").foregroundStyle(.orange)}
                DisclosureGroup("Published history (\(app.versions.count))") {
                    ForEach(app.versions) { version in
                        HStack {
                            Button("\(version.scope) · \(version.headSha.prefix(8)) · @\(version.publisher ?? "unknown")") { app.perform { try await app.loadVersion(version.id) } }
                            Spacer()
                            if let url=URL(string:app.viewerLink(version.id)) { Link("Browser",destination:url) }
                        }.padding(.vertical,4)
                    }
                    if app.nextVersionCursor != nil { Button("Load older versions") {app.perform{try await app.loadVersions(more:true)}} }
                }
                if let version=app.selectedVersion {
                    HStack { Text("Published version \(version["id"].string.prefix(8))").font(.headline); Spacer(); Button("Back to local") {app.selectedVersion=nil} }
                    Text("Pinned revision \(version["headSha"].string.prefix(8)) · publisher @\(version["provenance"]["publisher"].string)").font(.caption)
                    if version["archived"] == .bool(true) {Text("Archived walkthrough — pinned to an earlier PR revision.").foregroundStyle(.orange)}
                    if version["scope"].string != "full" {Text("\(version["startSha"].string.prefix(8)) → \(version["endSha"].string.prefix(8))").font(.caption.monospaced())}
                    WalkthroughContent(result:version["result"],revision:version["headSha"].string,versionId:version["id"].string)
                } else if let run {
                    Picker("Local history",selection:Binding(get:{selectedRun ?? run["id"].string},set:{selectedRun=$0})) {
                        ForEach(app.local.runs.indices,id:\.self) { index in
                            let saved=app.local.runs[index]
                            Text("\(saved["scope"].string) · \(saved["headSha"].string.prefix(8)) · \(saved["createdAt"].string)").tag(saved["id"].string)
                        }
                    }
                    if run["headSha"].string != app.workspace?.pull.head.sha || run["baseSha"].string != app.workspace?.pull.base.sha { Text("Archived walkthrough — source and AI selections retain the captured revision.").foregroundStyle(.orange) }
                    HStack {
                        Button("Edit walkthrough") {editing=EditableRun(value:run)}
                        Button("Publish to repository…") { app.perform { try await app.preparePublication(run); publishing=run["id"].string } }
                        Spacer(); Button("Mark walkthrough complete") {app.complete(run)}
                    }
                    if let url=app.local.publications[run["id"].string]?.url,let link=URL(string:url) {Link("Open published version",destination:link)}
                    WalkthroughContent(result:run["result"],revision:run["headSha"].string,localRun:run)
                } else {ContentUnavailableView("No local walkthroughs",systemImage:"sparkles",description:Text("Generate a walkthrough with your local CLI, or open a published version above."))}
            }.padding(18)
        }.sheet(item:$editing) {item in WalkthroughEditor(run:item.value){value in
            var value=value
            if app.local.publications[value["id"].string] != nil {value=value.replacing(path:["id"],with:.string(UUID().uuidString.lowercased()));app.local.runs.insert(value,at:0)}
            else if let index=app.local.runs.firstIndex(where:{$0["id"]==value["id"]}) {app.local.runs[index]=value}
            selectedRun=value["id"].string;editing=nil
        }}
        .sheet(isPresented:Binding(get:{publishing != nil},set:{if !$0 {publishing=nil}})) {
            VStack(alignment:.leading,spacing:18) {
                Text("Publish to repository").font(.title2)
                Text("\(app.selectedPull?.owner ?? "")/\(app.selectedPull?.repo ?? "") #\(app.selectedPull?.number ?? 0)").font(.headline)
                Text("Publishing as @\(app.identity?.login ?? "")").textSelection(.enabled)
                Text("People with current GitHub access to this repository and the GitHub App can read this immutable version. Your AI conversations and scratch edits stay on this Mac.")
                if let id=publishing,let attempt=app.local.publications[id] {Text("Revision \(attempt.envelope["headSha"].string.prefix(8)) · \(attempt.envelope["scope"].string)").font(.caption)}
                HStack {Button("Cancel"){publishing=nil};Spacer();Button("Publish"){if let run=app.local.runs.first(where:{$0["id"].string==publishing}){app.perform{try await app.publish(run);publishing=nil}}}.buttonStyle(.borderedProminent)}
                if let error=app.error {Text(error).foregroundStyle(.red)}
            }.padding(24).frame(width:520).disabled(app.busy)
        }
    }
}
private struct EditableRun: Identifiable {let value:JSONValue;var id:String{value["id"].string}}
struct WalkthroughContent: View {
    @EnvironmentObject var app:AppModel
    let result:JSONValue
    let revision:String
    var versionId:String?=nil
    var localRun:JSONValue?=nil
    @State private var code:SourceCode?
    @State private var codeSide="head"
    @State private var showCode=false
    var body:some View {
        VStack(alignment:.leading,spacing:18) {
            section(result["anchor"],heading:"Anchor")
            if case .array(let slices)=result["slices"] {ForEach(slices.indices,id:\.self){index in section(slices[index],heading:"\(index+1). \(slices[index]["navLabel"].string)")}}
            if case .array(let omitted)=result["omittedFiles"],!omitted.isEmpty {DisclosureGroup("Other changed files"){ForEach(omitted.indices,id:\.self){i in Text("\(omitted[i]["file"].string): \(omitted[i]["reason"].string)").textSelection(.enabled)}}}
        }.sheet(isPresented:$showCode){if let code{VStack(alignment:.leading){Text("\(code.file) · \(code.sha.prefix(8))").font(.headline);NativeText(text:.constant(code.content),code:true,onAsk:{text,first,last in app.addSelection(SelectionContext(text:text,url:app.selectedPull?.url.absoluteString ?? "",revision:code.sha,file:code.file,side:codeSide,startLine:first,endLine:last))});Button("Close"){showCode=false}}.padding().frame(width:800,height:600)}}
    }
    private func section(_ part:JSONValue,heading:String)->some View {
        VStack(alignment:.leading,spacing:8){
            Text(heading).font(.caption).foregroundStyle(.secondary)
            NativeText(text:.constant(part["title"].string),onAsk:{text,_,_ in select(text)}).frame(height:45)
            MarkdownBlock(source:part["explanation"].string,revision:revision)
            HStack{Text(part["file"].string).font(.caption.monospaced()).textSelection(.enabled);Spacer();Menu("Pinned source") {Button("Base"){load(part["file"].string,side:"base")};Button("Head"){load(part["file"].string,side:"head")}}}
            NativeText(text:.constant(part["excerpt"].string),code:true,onAsk:{text,_,_ in select(text,file:part["file"].string)}).frame(height:150).background(.quaternary.opacity(0.3))
            if case .array(let beats)=part["beats"] {ForEach(beats.indices,id:\.self){i in MarkdownBlock(source:beats[i]["text"].string,revision:revision)}}
            if !part["takeaway"].string.isEmpty {MarkdownBlock(source:part["takeaway"].string,revision:revision)}
            if !part["rule"].string.isEmpty {MarkdownBlock(source:part["rule"].string,revision:revision)}
            Divider()
        }
    }
    private func select(_ text:String,file:String?=nil){app.addSelection(SelectionContext(text:text,url:app.selectedPull?.url.absoluteString ?? "",revision:revision,file:file))}
    private func load(_ file:String,side:String){app.perform{code=try await app.pinnedCode(file,side:side,versionId:versionId,run:localRun);codeSide=side;showCode=true}}
}
struct WalkthroughEditor:View {
    @EnvironmentObject var app:AppModel
    @State var run:JSONValue
    let save:(JSONValue)->Void
    @Environment(\.dismiss) private var dismiss
    var body:some View {
        VStack(alignment:.leading){Text("Edit walkthrough Markdown").font(.title2)
            ScrollView{VStack(alignment:.leading,spacing:16){editor(["result","anchor"])
                if case .array(let slices)=run["result"]["slices"] {ForEach(slices.indices,id:\.self){i in editor(["result","slices",String(i)])}}
            }}
            HStack{Button("Cancel"){dismiss()};Spacer();Button("Save local version"){save(run)}.buttonStyle(.borderedProminent)}
        }.padding(24).frame(width:760,height:760)
    }
    private func binding(_ path:[String])->Binding<String>{Binding(get:{run.at(path).string},set:{run=run.replacing(path:path,with:.string($0))})}
    private func editor(_ path:[String])->some View {
        VStack(alignment:.leading){TextField("Title",text:binding(path+["title"]));Text("Explanation").font(.headline);MarkdownComposer(text:binding(path+["explanation"]))
            ForEach(["rule","takeaway","next"],id:\.self){key in if run.at(path+[key]) != .null {Text(key.capitalized).font(.caption);MarkdownComposer(text:binding(path+[key]))}}
            if case .array(let beats)=run.at(path+["beats"]){ForEach(beats.indices,id:\.self){i in TextField("Paragraph title",text:binding(path+["beats",String(i),"title"]));MarkdownComposer(text:binding(path+["beats",String(i),"text"]))}}
            Divider()
        }
    }
}
