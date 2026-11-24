import SwiftUI
import WivynKit

/// Poetic Chinese date & quiet-hour section header inserted between turns across days or long pauses.
struct EditorialTimeDivider: View {
  let header: EditorialTime.SectionHeader

  var body: some View {
    VStack(spacing: header.major ? 5 : 2) {
      HStack(spacing: 12) {
        LinearGradient(
          colors: [.clear, Palette.line2.opacity(header.major ? 0.72 : 0.48)],
          startPoint: .leading,
          endPoint: .trailing
        )
        .frame(height: 0.5)

        if header.major {
          Rectangle()
            .fill(Palette.wisteria.opacity(0.46))
            .frame(width: 3.2, height: 3.2)
            .rotationEffect(.degrees(45))
        }

        Text(header.title)
          .font(header.major ? Typeface.greeting(13.5) : Typeface.greeting(12))
          .tracking(header.major ? 2.0 : 1.2)
          .foregroundStyle(header.major ? Palette.ink2 : Palette.ink3)
          .fixedSize()

        if header.major {
          Rectangle()
            .fill(Palette.wisteria.opacity(0.46))
            .frame(width: 3.2, height: 3.2)
            .rotationEffect(.degrees(45))
        }

        LinearGradient(
          colors: [Palette.line2.opacity(header.major ? 0.72 : 0.48), .clear],
          startPoint: .leading,
          endPoint: .trailing
        )
        .frame(height: 0.5)
      }

      if let subtitle = header.subtitle {
        Text(Typeface.voice(subtitle, size: 11.5))
          .foregroundStyle(Palette.ink4)
      }
    }
    .padding(.top, header.major ? 18 : 12)
    .padding(.bottom, header.major ? 12 : 8)
    .accessibilityElement(children: .combine)
  }
}

/// Wraps a settled Wivyn reply with an unobtrusive right-margin swallowtail silk bookmark ribbon
/// and an inline editable italic margin note once tucked.
struct TranscriptBookmarkRow<Content: View>: View {
  let conversationId: ConversationId?
  let blockId: String
  let messageText: String
  let live: Bool
  let highlighted: Bool
  @ViewBuilder var content: Content

  @Environment(Session.self) private var session
  @State private var rowHovered = false
  @State private var tabHovered = false
  @State private var editingNote = false
  @State private var draftNote = ""
  @State private var atmosphere = AtmospherePreferences.shared

  private var existing: PassageBookmark? {
    session.bookmarks.bookmark(conversationId: conversationId, blockId: blockId)
  }

  private var canBookmark: Bool {
    atmosphere.editorialEnabled && !live && conversationId != nil && !messageText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
  }

  var body: some View {
    let pinned = existing != nil
    let showTab = pinned || rowHovered || tabHovered
    VStack(alignment: .leading, spacing: 8) {
      content

      if canBookmark, let bookmark = existing {
        bookmarkNoteStrip(bookmark)
          .transition(.mist(blur: 3, y: -3))
      }
    }
    .background {
      if highlighted {
        RoundedRectangle(cornerRadius: Metrics.radius + 2)
          .fill(Palette.wisteriaSoft.opacity(0.68))
          .padding(-10)
          .transition(.mist(blur: 6, scale: 0.99))
      }
    }
    .overlay(alignment: .topTrailing) {
      if canBookmark {
        Button {
          toggleBookmark()
        } label: {
          ZStack {
            // Keeps the button's hit-test and Accessibility geometry alive at rest with zero visual contrast against the page.
            Palette.paper.opacity(0.004).frame(width: 30, height: 20)
            SwallowtailBookmarkTab(pinned: pinned, hovered: showTab)
              .opacity(pinned ? 1 : (showTab ? 0.92 : 0))
          }
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .onHover { inside in
          if inside && ScrollActivity.isScrolling { return }
          withAnimation(inside ? Motion.hoverIn : Motion.hoverOut) { tabHovered = inside }
        }
        .offset(x: pinned ? 22 : (showTab ? 22 : 26), y: 2)
        .help(pinned ? "取下这枚紫藤书签" : "在纸缘夹一枚紫藤书签")
        .accessibilityLabel(pinned ? "取下紫藤书签" : "夹一枚紫藤书签")
      }
    }
    .onHover { inside in
      if inside && ScrollActivity.isScrolling { return }
      withAnimation(inside ? Motion.hoverIn : Motion.hoverOut) {
        rowHovered = inside
      }
    }
    .animation(Motion.spring(0.32, bounce: 0.14) ?? Motion.leave, value: pinned)
    .animation(Motion.fade(0.25), value: highlighted)
  }

  private func bookmarkNoteStrip(_ bookmark: PassageBookmark) -> some View {
    HStack(spacing: 8) {
      Capsule()
        .fill(Palette.wisteria.opacity(0.68))
        .frame(width: 1.5, height: 14)

      if editingNote {
        TextField("写一句眉批…", text: $draftNote)
          .textFieldStyle(.plain)
          .font(Typeface.italic(11.5))
          .foregroundStyle(Palette.wisteriaInk)
          .onSubmit { commitNote() }
          .onExitCommand { editingNote = false }
        Button("完成") { commitNote() }
          .buttonStyle(.plain)
          .font(Typeface.ui(10.5, weight: .medium))
          .foregroundStyle(Palette.wisteria)
      } else {
        Text(Typeface.voice(bookmark.note.isEmpty ? "留一页记号" : bookmark.note, size: 11.5))
          .foregroundStyle(Palette.ink3)
          .onTapGesture {
            draftNote = bookmark.note
            editingNote = true
          }
      }
      Spacer(minLength: 4)
      if !editingNote {
        Button {
          toggleBookmark()
        } label: {
          Image(systemName: "xmark")
            .font(Typeface.ui(8.5, weight: .medium))
            .foregroundStyle(Palette.ink4)
        }
        .buttonStyle(.plain)
        .opacity(rowHovered || tabHovered ? 0.85 : 0.35)
        .help("取下书签")
      }
    }
    .padding(.leading, 2)
    .padding(.vertical, 2)
  }

  private func toggleBookmark() {
    guard let conversationId else { return }
    let added = session.bookmarks.toggle(conversationId: conversationId, blockId: blockId, text: messageText)
    editingNote = false
    WivynSoundEngine.shared.trigger(added ? .quoteTuck : .pulseTap)
  }

  private func commitNote() {
    guard let conversationId else { return }
    session.bookmarks.updateNote(conversationId: conversationId, blockId: blockId, note: draftNote)
    editingNote = false
  }
}

/// Physical swallowtail silk bookmark ribbon perched along the right paper margin.
private struct SwallowtailBookmarkTab: View {
  let pinned: Bool
  let hovered: Bool

  var body: some View {
    SwallowtailShape()
      .fill(
        LinearGradient(
          colors: pinned
            ? [Palette.wisteria, Palette.wisteriaHover]
            : [Palette.wisteriaSoft, Palette.wisteria.opacity(0.36)],
          startPoint: .leading,
          endPoint: .trailing
        )
      )
      .overlay(alignment: .top) {
        if pinned {
          Rectangle()
            .fill(Palette.pureWhite.opacity(0.28))
            .frame(height: 0.5)
        }
      }
      .frame(width: 24, height: 12)
      .shadow(color: Palette.shadow.opacity(pinned ? 0.18 : 0.06), radius: 2.5, y: 1)
      .padding(.vertical, 4)
      .padding(.horizontal, 3)
      .contentShape(.rect)
  }
}

private struct SwallowtailShape: Shape {
  func path(in rect: CGRect) -> Path {
    var p = Path()
    p.move(to: CGPoint(x: rect.minX, y: rect.minY))
    p.addLine(to: CGPoint(x: rect.maxX, y: rect.minY))
    p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
    p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
    p.addLine(to: CGPoint(x: rect.minX + 5.5, y: rect.midY))
    p.closeSubpath()
    return p
  }
}

/// Quiet top-right floating pill listing tucked bookmarks for the active conversation.
struct BookmarkIndexPill: View {
  let bookmarks: [PassageBookmark]
  let onJump: (PassageBookmark) -> Void
  let onRemove: (PassageBookmark) -> Void
  @State private var open = false
  @State private var hovered = false

  var body: some View {
    Button {
      withAnimation(Motion.spring(0.24) ?? Motion.leave) { open.toggle() }
    } label: {
      HStack(spacing: 5) {
        Image(systemName: "bookmark.fill")
          .font(Typeface.ui(9.5))
          .foregroundStyle(Palette.wisteria)
        Text("\(bookmarks.count)")
          .font(Typeface.mono(10.5, weight: .medium))
          .foregroundStyle(Palette.wisteriaInk)
      }
      .padding(.horizontal, 9)
      .frame(height: 24)
      .background(Palette.surface.opacity(hovered || open ? 0.95 : 0.78), in: Capsule())
      .overlay(Capsule().strokeBorder(open ? Palette.wisteria.opacity(0.42) : Palette.line, lineWidth: 0.6))
      .shadow(color: Palette.shadow.opacity(0.08), radius: 8, y: 3)
    }
    .buttonStyle(Squish(small: true))
    .onHover { hovered = $0 }
    .help("本页夹了 \(bookmarks.count) 枚紫藤书签")
    .accessibilityLabel("本页夹了 \(bookmarks.count) 枚紫藤书签")
    .accessibilityIdentifier("transcript.bookmarkIndex")
    .popover(isPresented: $open, arrowEdge: .bottom) {
      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Text("本页紫藤书签")
            .font(Typeface.label(Metrics.label))
            .foregroundStyle(Palette.ink2)
          Spacer(minLength: 8)
          Text("\(bookmarks.count) 枚")
            .font(Typeface.ui(10.5))
            .foregroundStyle(Palette.ink4)
        }
        .padding(.horizontal, 4)
        .padding(.bottom, 2)

        ForEach(bookmarks) { item in
          HStack(alignment: .top, spacing: 8) {
            Button {
              open = false
              onJump(item)
            } label: {
              VStack(alignment: .leading, spacing: 3) {
                Text(Typeface.voice(item.note.isEmpty ? "留一页记号" : item.note, size: 12))
                  .foregroundStyle(Palette.ink)
                  .lineLimit(1)
                Text(item.excerpt)
                  .font(Typeface.ui(10.5))
                  .foregroundStyle(Palette.ink3)
                  .lineLimit(2)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
            }
            .buttonStyle(.plain)

            Button {
              onRemove(item)
            } label: {
              Image(systemName: "xmark")
                .font(Typeface.ui(9))
                .foregroundStyle(Palette.ink4)
                .frame(width: 18, height: 18)
            }
            .buttonStyle(.plain)
            .help("取下书签")
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 7)
          .background(Palette.paper, in: .rect(cornerRadius: 8))
          .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Palette.lineSoft, lineWidth: 0.5))
        }
      }
      .padding(10)
      .frame(width: 280)
      .background(Palette.surface)
    }
  }
}
