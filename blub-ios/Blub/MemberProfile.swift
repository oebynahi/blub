import SwiftUI

struct MemberHandle: View {
    let handle: String
    let model: AppModel
    @State private var showing = false

    var body: some View {
        Button("@" + handle) { showing = true }
            .buttonStyle(.borderless)
            .accessibilityLabel("View @"+handle+"’s profile")
            .sheet(isPresented: $showing) {
                NavigationStack {
                    MemberProfile(handle: handle, model: model)
                        .toolbar { Button("Done") { showing = false } }
                }
            }
    }
}

private struct MemberProfile: View {
    struct Member: Decodable {
        let profile: FeedResponse.Profile
        let canView: Bool
        enum CodingKeys: String, CodingKey { case can_view }
        init(from decoder: Decoder) throws {
            profile = try FeedResponse.Profile(from: decoder)
            let fields = try decoder.container(keyedBy: CodingKeys.self)
            canView = try fields.decode(Int.self, forKey: .can_view) != 0
        }
    }
    let handle: String
    let model: AppModel
    @State private var member: Member?
    @State private var error: String?
    @Environment(\.dismiss) private var dismiss
    @State private var report = ""
    @State private var reporting = false
    @State private var blocking = false
    @State private var feedback: String?
    @State private var sending = false
    @State private var attempt = 0

    var body: some View {
        Group {
            if let member {
                ProfileScreen(model: model, me: member.profile, visiting: true, canView: member.canView)
            } else if let error {
                VStack { Text(error); Button("Retry") { attempt += 1 } }
            } else {
                ProgressView("Loading profile…")
            }
        }.toolbar {
            if let member, member.profile.id != model.data?.me?.id {
                Menu("Safety") {
                    Button("Report member") { reporting = true }
                    Button("Block member", role: .destructive) { blocking = true }
                }.disabled(sending)
            }
        }.alert("Report @"+handle, isPresented: $reporting) {
            TextField("Describe the post, comment or concern", text: $report)
            Button("Cancel", role: .cancel) {}
            Button("Send") { Task { await submit("report") } }.disabled(report.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }.confirmationDialog("Block @"+handle+" and remove your connection?", isPresented: $blocking, titleVisibility: .visible) {
            Button("Block", role: .destructive) { Task { await submit("block") } }
        }.alert(feedback ?? "", isPresented: Binding(get:{feedback != nil},set:{if !$0 {feedback=nil}})) { Button("OK") {} }
        .task(id: attempt) {
            error = nil
            do { member = try await model.service.read(["action":"member", "handle":handle]) }
            catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }
    private func submit(_ action: String) async {
        guard let member, !sending else { return }
        sending = true
        defer { sending = false }
        do {
            try await model.service.write(["action":action, "user":member.profile.id, "details":report])
            if action == "block" { await model.load(); dismiss() }
            else { report = ""; feedback = "Report received." }
        } catch { feedback = error.localizedDescription }
    }

}
