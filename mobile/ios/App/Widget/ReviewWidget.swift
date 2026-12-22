import PhoneLogic
import SwiftUI
import WidgetKit

/// How many cards are due, on the home screen and the lock screen.
@main
struct ReviewWidget: Widget {

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "review", provider: Counts()) { CountView(count: $0.count) }
            .configurationDisplayName("widget_label")
            .description("widget_description")
            .supportedFamilies([.systemSmall, .systemMedium, .accessoryInline, .accessoryCircular, .accessoryRectangular])
    }
}

struct Counted: TimelineEntry {
    let date: Date
    let count: DueCount

    init(_ look: WidgetPlan.Look) {
        date = Date(timeIntervalSince1970: TimeInterval(look.at))
        count = look.count
    }
}

/// Every look until the words change no more, each at its moment. The app asks for new ones when it learns something.
struct Counts: TimelineProvider {

    private static func plan() -> WidgetPlan? { PhoneStore.read()?.widget(.now) }

    /// Shown while the phone cannot read yet, and in the list of widgets.
    private static let sample: Counted = {
        let now = Int64.now
        let due = DueTimes(at: now, owed: 12, when: [], many: [], until: now)
        return Counted(WidgetPlan.make(.in, due: due, contact: now, now: now).looks[0])
    }()

    func placeholder(in context: Context) -> Counted { Self.sample }

    func getSnapshot(in context: Context, completion: @escaping (Counted) -> Void) {
        completion(context.isPreview ? Self.sample : Self.plan().map { Counted($0.looks[0]) } ?? Self.sample)
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<Counted>) -> Void) {
        guard let plan = Self.plan() else {
            completion(Timeline(entries: [Counted(WidgetPlan.make(.in, due: nil, contact: 0, now: .now).looks[0])], policy: .after(Date().addingTimeInterval(900))))
            return
        }
        completion(Timeline(entries: plan.looks.map(Counted.init), policy: plan.goesOn ? .atEnd : .never))
    }
}

struct CountView: View {

    let count: DueCount
    @Environment(\.widgetFamily) private var family
    @ScaledMetric(relativeTo: .largeTitle) private var large = 46.0

    private var isNumber: Bool { count.words == .count }
    private var number: String { Words.number(count) }

    var body: some View {
        look
            .containerBackground(for: .widget) { Color("Page") }
            .widgetURL(URL(string: "\(Bundle.main.object(forInfoDictionaryKey: "TMPage") as? String ?? "")/review"))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Words.of(count))
    }

    @ViewBuilder private var look: some View {
        switch family {
        case .accessoryInline: Text(Words.of(count))
        case .accessoryCircular: circle
        case .accessoryRectangular: line
        default: square
        }
    }

    private var square: some View {
        VStack(alignment: .leading, spacing: 0) {
            Image("Mark")
                .resizable()
                .frame(width: 24, height: 24)
                .foregroundStyle(Color("InkSoft"))
                .frame(maxWidth: .infinity, alignment: .trailing)
            Spacer(minLength: 0)
            if isNumber {
                Text(number)
                    .font(.system(size: large, weight: .medium))
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                Text("due_unit")
                    .font(.subheadline)
                    .foregroundStyle(Color("InkSoft"))
                    .lineLimit(2)
                    .minimumScaleFactor(0.8)
            } else {
                Text(Words.of(count))
                    .font(.title3.weight(.medium))
                    .lineLimit(3)
                    .minimumScaleFactor(0.7)
            }
        }
        .foregroundStyle(Color("Ink"))
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    /// Too small for words: the mark alone when there is no number.
    private var circle: some View {
        ZStack {
            AccessoryWidgetBackground()
            if isNumber {
                Text(number)
                    .font(.title2.weight(.medium))
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
                    .padding(6)
            } else {
                Image("Mark").resizable().frame(width: 26, height: 26)
            }
        }
    }

    private var line: some View {
        HStack(spacing: 8) {
            Image("Mark").resizable().frame(width: 22, height: 22)
            Text(Words.of(count))
                .font(.headline)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
