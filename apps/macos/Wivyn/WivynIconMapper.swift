import KubaiIcons

/// Curated, exhaustive mapping from legacy SF Symbol identifiers (used by dynamic model properties such as
/// file types, site metadata, mind node kinds, and tool categories) to `KubaiLineName`.
enum WivynIconMapper {
  static func lineName(for symbol: String) -> KubaiLineName {
    switch symbol {
    // Navigation & panels
    case "sidebar.left": .panelLeftClose
    case "sidebar.right": .panelRight
    case "map", "map.fill": .map
    case "magnifyingglass": .search
    case "gearshape", "gearshape.fill": .settings
    case "slider.horizontal.3": .sliders
    case "circle.lefthalf.filled": .contrast
    case "cpu": .cpu
    case "wrench.and.screwdriver", "wrench": .wrench
    case "calendar": .calendarDays
    case "camera.macro": .orbit
    case "clock", "clock.badge.checkmark": .clockCheck
    case "clock.badge.exclamationmark": .clockAlert
    case "rectangle.compress.vertical": .chevronsDownUp
    case "rectangle.expand.vertical": .chevronsUpDown
    case "bolt", "bolt.horizontal", "bolt.fill": .zap
    case "paperplane", "paperplane.fill": .send
    case "wand.and.stars": .wandSparkles
    case "point.3.connected.trianglepath.dotted": .waypoints
    case "curlybraces": .braces
    case "globe", "safari": .globe
    case "waveform", "waveform.path": .audioWaveform
    case "sparkles": .sparkles
    case "sparkle": .sparkle
    case "moon", "moon.fill": .moon
    case "sun.max", "sun.max.fill": .sunMedium
    case "bell", "bell.fill": .bell

    // Chevrons & arrows
    case "chevron.left": .chevronLeft
    case "chevron.right": .chevronRight
    case "chevron.down": .chevronDown
    case "chevron.up": .chevronUp
    case "chevron.up.chevron.down": .chevronsUpDown
    case "arrow.up": .arrowUp
    case "arrow.down": .arrowDown
    case "arrow.left": .arrowLeft
    case "arrow.right": .arrowRight
    case "arrow.up.right", "arrow.up.forward", "arrow.up.forward.app": .arrowUpRight
    case "arrow.up.left": .arrowUpLeft
    case "arrow.down.right": .arrowDownRight
    case "arrow.down.left": .arrowDownLeft
    case "arrow.down.to.line": .arrowDownToLine
    case "arrow.turn.down.right": .cornerDownRight
    case "arrow.uturn.backward": .undo2
    case "arrow.clockwise": .rotateCw
    case "arrow.counterclockwise": .rotateCcw
    case "arrow.triangle.branch": .gitBranch
    case "arrow.up.left.and.arrow.down.right": .maximize
    case "arrow.down.right.and.arrow.up.left": .minimize
    case "return": .cornerDownLeft

    // Basic controls & status
    case "plus": .plus
    case "minus": .minus
    case "xmark": .x
    case "xmark.circle", "xmark.circle.fill": .circleX
    case "checkmark": .check
    case "checkmark.circle", "checkmark.circle.fill": .circleCheck
    case "checkmark.square", "checkmark.square.fill": .checkbox
    case "checkmark.seal", "checkmark.seal.fill": .shieldCheck
    case "checkmark.shield": .shieldCheck
    case "circle": .circle
    case "circle.dotted.circle": .circleDotDashed
    case "square": .square
    case "ellipsis": .moreHorizontal
    case "pin", "pin.fill": .pin
    case "pin.slash": .pinOff
    case "bookmark", "bookmark.fill": .bookmark
    case "bookmark.slash": .bookmarkX
    case "lock", "lock.fill": .lock
    case "lock.open": .lockOpen
    case "trash", "trash.fill": .trash
    case "scissors": .scissors
    case "info.circle": .info
    case "exclamationmark": .exclamationMark
    case "exclamationmark.circle", "exclamationmark.circle.fill": .circleAlert
    case "exclamationmark.triangle", "exclamationmark.triangle.fill": .triangleAlert
    case "exclamationmark.shield", "exclamationmark.shield.fill": .shieldAlert
    case "stop.circle", "stop.fill": .circleStop
    case "line.3.horizontal.decrease": .filter

    // Files, code & documents
    case "folder", "folder.fill": .folder
    case "folder.badge.plus": .folderPlus
    case "doc", "doc.text", "doc.plaintext", "doc.richtext": .fileText
    case "doc.badge.gearshape": .fileSliders
    case "doc.on.doc": .copy
    case "doc.on.clipboard": .clipboardPaste
    case "doc.zipper": .fileArchive
    case "square.and.pencil", "pencil": .squarePen
    case "plusminus": .diff
    case "terminal": .terminal
    case "chevron.left.forwardslash.chevron.right": .code
    case "tablecells": .fileSpreadsheet
    case "books.vertical", "book", "book.closed": .bookStack
    case "checklist": .listChecks
    case "list.bullet.rectangle", "list.bullet": .listTodo
    case "list.bullet.indent": .listTree
    case "paperclip": .paperclip
    case "link": .link
    case "puzzlepiece", "puzzlepiece.extension": .puzzle
    case "tray.and.arrow.up": .arrowUp
    case "square.stack.3d.down.right", "square.stack.3d.up": .layers
    case "text.insert": .cornerDownRight
    case "text.quote", "quote.opening": .textQuote

    // Communication & windows
    case "bubble", "bubble.left", "bubble.left.and.bubble.right": .messageCircle
    case "questionmark.bubble": .messageCircleQuestion
    case "macwindow", "macwindow.on.rectangle", "macwindow.badge.plus": .appWindowMac

    // Media & video
    case "photo", "photo.artframe": .image
    case "photo.badge.exclamationmark": .imageOff
    case "film", "film.stack": .film
    case "play.fill", "play": .play
    case "play.rectangle": .playCircle
    case "pause.fill", "pause": .pause
    case "speaker.wave.2", "speaker.wave.2.fill": .volume2
    case "speaker.slash", "speaker.slash.fill": .volumeX
    case "camera", "camera.viewfinder": .camera
    case "viewfinder": .scan
    case "music.note", "waveform.circle": .audioWaveform
    case "pip.enter", "pip.exit": .pictureInPicture

    // Feature map / mind / semantic kinds
    case "eye", "eye.fill": .eye
    case "eye.slash": .eyeOff
    case "compass": .compass
    case "heart", "heart.fill": .heart
    case "person", "person.fill": .user
    case "tag", "tag.fill": .tag
    case "flag", "flag.fill": .flag
    case "flame", "flame.fill": .flame
    case "leaf", "leaf.fill": .leaf
    case "star", "star.fill": .star
    case "cube", "shippingbox": .fileBox
    case "rectangle.3.group", "rectangle.stack": .layers
    case "hand.tap", "cursorarrow.click": .mousePointerClick
    case "hammer", "hammer.fill": .hammer
    case "stethoscope": .activity
    case "lightbulb", "lightbulb.fill": .lightbulb
    case "brain", "brain.head.profile": .brain
    case "link.circle": .link2
    case "network": .network
    case "arrow.left.arrow.right": .arrowLeftRight
    case "arrow.triangle.2.circlepath": .rotateCw
    case "plus.circle", "plus.circle.fill": .circlePlus
    case "minus.circle", "minus.circle.fill": .circleMinus
    case "pencil.line", "pencil.and.outline": .pencil
    case "rectangle.on.rectangle": .copy
    case "doc.text.magnifyingglass": .fileSearch
    case "magnifyingglass.circle": .search
    case "archivebox": .archive
    case "clock.arrow.circlepath": .history
    case "person.2": .users
    case "building.2": .building
    case "terminal.fill": .squareTerminal
    case "video", "video.fill": .video
    case "binoculars": .binoculars
    case "rectangle.dashed": .squareDashed
    case "square.on.square", "square.stack": .layers
    case "circle.inset.filled", "smallcircle.filled.circle": .circleDot
    case "person.text.rectangle": .user
    case "rectangle.portrait.and.arrow.right": .logOut

    default: .circleDot
    }
  }
}
