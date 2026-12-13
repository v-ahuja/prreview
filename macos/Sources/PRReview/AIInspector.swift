import SwiftUI
import UniformTypeIdentifiers
import PRReviewCore

struct AIInspector: View {
    @EnvironmentObject var app:AppModel
    @State private var importing=false
    var thread:AIThread? {app.local.threads.first{$0.id==app.selectedThread}}
    var body:some View {
        VStack(alignment:.leading,spacing:12){
            HStack{Text("Ask AI").font(.title3.bold());Spacer();Button{app.selectedThread=nil;app.pendingSelections=[]}label:{Image(systemName:"square.and.pencil")}.help("New thread for this PR")}
            Picker("Thread",selection:$app.selectedThread){Text("New thread").tag(Optional<UUID>.none);ForEach(app.local.threads){thread in Text(thread.title).tag(Optional(thread.id))}}
            Text("Private on this Mac · \(app.runner.capitalized) \(app.model)").font(.caption).foregroundStyle(.secondary)
            ScrollView{
                LazyVStack(alignment:.leading,spacing:16){
                    if let thread{ForEach(thread.messages){message in
                        VStack(alignment:.leading,spacing:6){Text(message.role=="user" ? "You":"AI").font(.caption.bold());MarkdownBlock(source:message.text)
                            ForEach(message.attachments){attachment in attachmentView(attachment,removable:false)}
                        }
                    }}else{Text("Select text in a description, comment, diff, walkthrough or AI reply, then choose Ask AI from its context menu. Review the captured content below before sending.").foregroundStyle(.secondary)}
                }
            }
            Divider()
            if !app.pendingSelections.isEmpty {
                Text("Will send these selections").font(.headline)
                ScrollView{VStack(alignment:.leading){ForEach(app.pendingSelections){attachment in attachmentView(attachment,removable:true)}}}.frame(maxHeight:220)
            }
            MarkdownComposer(text:$app.question)
            HStack{Button("Attach image…"){importing=true};Spacer();Button("Send"){app.perform{try await app.ask()}}.buttonStyle(.borderedProminent).disabled(app.question.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)}
        }.padding(12)
        .fileImporter(isPresented:$importing,allowedContentTypes:[.png,.jpeg,UTType("org.webmproject.webp") ?? .image]){result in
            do{
                let url=try result.get();let granted=url.startAccessingSecurityScopedResource();defer{if granted{url.stopAccessingSecurityScopedResource()}}
                let data=try Data(contentsOf:url)
                guard data.count<=2_000_000 else{throw APIError(status:422,message:"Choose an image smaller than 2 MB.")}
                let type:String
                if data.prefix(8)==Data([137,80,78,71,13,10,26,10]){type="png"}
                else if data.prefix(3)==Data([255,216,255]){type="jpeg"}
                else if String(data:data.prefix(4),encoding:.ascii)=="RIFF",String(data:data.dropFirst(8).prefix(4),encoding:.ascii)=="WEBP"{type="webp"}
                else{throw APIError(status:422,message:"Choose a PNG, JPEG or WebP image.")}
                var attachment=SelectionContext(text:url.lastPathComponent,url:app.selectedPull?.url.absoluteString ?? "",revision:app.workspace?.pull.head.sha ?? "")
                attachment.image=data;attachment.imageType=type;app.addSelection(attachment)
            }catch{app.error=error.localizedDescription}
        }
    }
    private func attachmentView(_ attachment:SelectionContext,removable:Bool)->some View {
        VStack(alignment:.leading,spacing:4){
            HStack{Text(attachment.file ?? "Selection").font(.caption.bold());Spacer();if removable{Button{app.pendingSelections.removeAll{$0.id==attachment.id}}label:{Image(systemName:"xmark")}.buttonStyle(.plain)}}
            if let data=attachment.image,let image=NSImage(data:data){Image(nsImage:image).resizable().scaledToFit().frame(maxHeight:120)}
            NativeText(text:.constant(attachment.text),code:attachment.file != nil,onAsk:{text,_,_ in var context=attachment;context.text=text;context.id=UUID();app.addSelection(context)}).frame(height:90)
            Text("\(attachment.revision.prefix(8))\(attachment.side.map{" · \($0)"} ?? "")\(attachment.startLine.map{" · line \($0)"} ?? "")").font(.caption2.monospaced()).foregroundStyle(attachment.revision==app.workspace?.pull.head.sha ? Color.secondary:Color.orange)
            if attachment.revision != app.workspace?.pull.head.sha {Text("Captured at a different revision").font(.caption2).foregroundStyle(.orange)}
            if let source=attachment.sourceMarkdown{DisclosureGroup("Original Markdown"){NativeText(text:.constant(source)).frame(height:100)}}
        }.padding(8).background(.quaternary.opacity(0.4),in:RoundedRectangle(cornerRadius:6))
    }
}
