import SwiftUI
import PRReviewCore

struct FilesView: View {
    @EnvironmentObject var app: AppModel
    let workspace: Workspace
    @State private var file: String?
    @State private var filter = ""
    @State private var layout = "Split"
    @State private var hideWhitespace = false
    @State private var source: SourceCode?
    @State private var sourceSide = "head"
    @State private var scratch = false
    @State private var draft: ReviewDraft?
    @State private var batchConfirm = false
    var files: [ChangedFile] { workspace.files.filter { filter.isEmpty || $0.filename.localizedCaseInsensitiveContains(filter) } }
    var current: ChangedFile? { workspace.files.first { $0.filename == file } ?? files.first }
    var body: some View {
        VStack(spacing:0) {
            HStack {
                TextField("Filter files",text:$filter).textFieldStyle(.roundedBorder).frame(maxWidth:220)
                Picker("Diff layout",selection:$layout) { Text("Split").tag("Split"); Text("Unified").tag("Unified") }.pickerStyle(.segmented).frame(width:160)
                Toggle("Hide whitespace",isOn:$hideWhitespace).toggleStyle(.checkbox)
                Spacer()
                if !app.selectedSuggestions.isEmpty { Button("Apply \(app.selectedSuggestions.count) suggestions…") { batchConfirm = true } }
            }.padding(10)
            HSplitView {
                List(files,selection:$file) { item in
                    HStack { Text(item.filename).font(.caption).lineLimit(2); Spacer(); Text("+\(item.additions) −\(item.deletions)").font(.caption2).foregroundStyle(.secondary) }.tag(item.filename)
                }.frame(minWidth:140,idealWidth:180,maxWidth:260)
                if let current {
                    VStack(spacing:0) {
                        HStack {
                            Text(current.filename).font(.headline).textSelection(.enabled)
                            Spacer()
                            Toggle("Viewed",isOn:Binding(get:{app.local.viewed.contains("\(workspace.pull.head.sha):\(current.filename)")},set:{ viewed in
                                app.perform { try await app.action(["action":.string("viewed"),"path":.string(current.filename),"viewed":.bool(viewed)])
                                    let key="\(workspace.pull.head.sha):\(current.filename)"; if viewed { app.local.viewed.insert(key) } else { app.local.viewed.remove(key) }
                                }
                            })).toggleStyle(.checkbox)
                            Menu("Expand context") {
                                if current.status != "added" { Button("Base source") { expand(current.filename,side:"base") } }
                                if current.status != "removed" { Button("Head source") { expand(current.filename,side:"head") } }
                            }
                            Button("File comment") { var d=ReviewDraft(commit:workspace.pull.head.sha,path:current.filename); d.subjectType="file"; draft=d }
                        }.padding(10)
                        if source?.file == current.filename || source?.file == current.previousFilename {
                            sourceView(current)
                        } else if let patch=current.patch {
                            diff(patch,current)
                        } else { ContentUnavailableView("No text patch",systemImage:"doc",description:Text("Expand a source side to inspect available text. Binary files and large files may only be viewable on GitHub.")) }
                        if !app.local.drafts.isEmpty {
                            DisclosureGroup("Saved review comments (\(app.local.drafts.count))") {
                                ScrollView { VStack(alignment:.leading) { ForEach(app.local.drafts) { saved in HStack {
                                    Text("\(saved.path):\(saved.line)").lineLimit(1)
                                    if saved.commit != workspace.pull.head.sha { Text("Stale").foregroundStyle(.orange) }
                                    Spacer(); Button("Edit / re-anchor") { draft=saved }; Button("Remove",role:.destructive) { app.local.drafts.removeAll{$0.id==saved.id} }
                                } } } }.frame(maxHeight:120)
                            }.padding(10)
                        }
                    }.frame(minWidth:340)
                }
            }
        }.onChange(of:file) { _,_ in source=nil; scratch=false }
        .sheet(item:$draft) { value in DraftEditor(draft:value,currentHead:workspace.pull.head.sha) { draft=nil } }
        .confirmationDialog("Commit the selected suggestions in one batch?",isPresented:$batchConfirm) {
            Button("Apply and commit") { app.perform { try await app.action(["action":.string("apply-suggestions"),"commentIds":.array(app.selectedSuggestions.sorted().map{.number(Double($0))})]); app.selectedSuggestions=[] } }
        }
    }
    private func expand(_ path:String,side:String) { app.perform { source=try await app.code(path,side:side); sourceSide=side; scratch=false } }
    @ViewBuilder private func sourceView(_ current:ChangedFile) -> some View {
        if let source {
            HStack { Text("\(source.sha.prefix(8)) · \(sourceSide)").font(.caption).foregroundStyle(.secondary); Spacer(); Toggle("Local scratch edit",isOn:$scratch).toggleStyle(.checkbox); Button("Return to diff") { self.source=nil } }.padding(8)
            NativeText(text:Binding(get:{scratch ? app.local.scratch["\(source.sha):\(source.file)"] ?? source.content : source.content},set:{app.local.scratch["\(source.sha):\(source.file)"]=$0}),editable:scratch,code:true,onAsk:{text,first,last in
                var context=SelectionContext(text:text,url:app.selectedPull?.url.absoluteString ?? "",revision:source.sha,file:source.file,side:sourceSide,startLine:first,endLine:last)
                if scratch { context.sourceMarkdown="Local scratch selection" }; app.addSelection(context)
            }).frame(maxWidth:.infinity,maxHeight:.infinity)
        }
    }
    private func diff(_ patch:String,_ current:ChangedFile) -> some View {
        let lines=DiffParser.parse(patch)
        return ScrollView([.vertical,.horizontal]) {
            LazyVStack(alignment:.leading,spacing:0) {
                if layout=="Split" {
                    ForEach(DiffParser.split(lines)) { row in
                        if !hideWhitespace || row.left?.text.trimmingCharacters(in:.whitespaces) != row.right?.text.trimmingCharacters(in:.whitespaces) || row.left?.kind != "-" {
                            HStack(spacing:0) { cell(row.left,side:"LEFT",file:current.filename).frame(minWidth:300,idealWidth:400); Divider(); cell(row.right,side:"RIGHT",file:current.filename).frame(minWidth:300,idealWidth:400) }.frame(height:28)
                        }
                    }
                } else { ForEach(lines) { line in cell(line,side:line.kind=="-" ? "LEFT":"RIGHT",file:current.filename).frame(minWidth:620).frame(height:28) } }
            }
        }
    }
    private func cell(_ line:DiffLine?,side:String,file:String) -> some View {
        HStack(spacing:2) {
            let number=side=="LEFT" ? line?.old : line?.new
            Text(number.map(String.init) ?? "").font(.system(size:11,design:.monospaced)).foregroundStyle(.secondary).frame(width:40,alignment:.trailing)
            if let line {
                NativeText(text:.constant(line.text),code:true,onAsk:{text,_,_ in app.addSelection(SelectionContext(text:text,url:app.selectedPull?.url.absoluteString ?? "",revision:side=="LEFT" ? workspace.mergeBaseSha:workspace.pull.head.sha,file:file,side:side,startLine:number,endLine:number)) })
                if let number { Button { draft=ReviewDraft(commit:workspace.pull.head.sha,path:file,side:side,line:number) } label:{Image(systemName:"plus.bubble")}.buttonStyle(.plain).padding(.trailing,5).help("Comment on line \(number)") }
            } else { Spacer() }
        }.background(line?.kind=="+" ? Color.green.opacity(0.1):line?.kind=="-" ? Color.red.opacity(0.1):Color.clear)
    }
}
struct DraftEditor: View {
    @EnvironmentObject var app:AppModel
    @State var draft:ReviewDraft
    let currentHead:String
    let dismiss:()->Void
    @State private var ranged=false
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            Text(draft.subjectType=="file" ? "File comment":"Review comment").font(.title2)
            Text(draft.path).font(.headline).textSelection(.enabled)
            if draft.commit != currentHead { Text("This draft is pinned to \(draft.commit.prefix(8)). Check the new diff and re-anchor before submitting.").foregroundStyle(.orange); Button("Re-anchor to current revision") { draft.commit=currentHead } }
            if draft.subjectType != "file" {
                HStack {
                    Picker("Side",selection:$draft.side) { Text("Base").tag("LEFT"); Text("Head").tag("RIGHT") }
                    TextField("End line",value:$draft.line,format:.number).frame(width:110)
                    Toggle("Line range",isOn:$ranged)
                    if ranged { TextField("Start line",value:Binding(get:{draft.startLine ?? draft.line},set:{draft.startLine=$0}),format:.number).frame(width:110) }
                }
            }
            MarkdownComposer(text:$draft.body)
            if draft.side=="RIGHT",draft.subjectType != "file" { Button("Insert suggestion") { draft.body += "\n```suggestion\nreplacement code\n```\n" } }
            HStack {
                Button("Cancel",action:dismiss); Spacer()
                if draft.subjectType != "file" { Button("Save to review") { save(); dismiss() } }
                Button("Comment now") { app.perform {
                    var input:[String:JSONValue]=[:]; if case .object(let value)=draft.payload {input=value}
                    input["action"] = .string("line-comment"); input["expectedHead"] = .string(draft.commit)
                    if !ranged { input.removeValue(forKey:"startLine"); input.removeValue(forKey:"startSide") }
                    try await app.action(input); app.local.drafts.removeAll{$0.id==draft.id}; dismiss()
                } }.buttonStyle(.borderedProminent).disabled(draft.body.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
            }
            if let error=app.error {Text(error).foregroundStyle(.red).textSelection(.enabled)}
        }.padding(24).frame(width:670).disabled(app.busy).onAppear {ranged=draft.startLine != nil}
    }
    private func save() {
        if !ranged {draft.startLine=nil}
        if let i=app.local.drafts.firstIndex(where:{$0.id==draft.id}) {app.local.drafts[i]=draft} else {app.local.drafts.append(draft)}
    }
}
