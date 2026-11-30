# Diagrammer

Draw data flow diagrams (DFD), state flow diagrams (SFD), program structure diagrams (PSD), and UML class diagrams in your browser. The editor runs without a build step. Labels support Greek, and new elements use a font size of 16.

[Open Diagrammer](https://teoalivanoglou.github.io/diagrammer/)

## Draw and edit

Open a section in the Toolbox, choose a symbol, and click the canvas to place it. For a connector, click its start and end. The open section determines what `A` draws. The editor remembers the last section and opens the matching section when you select a symbol.

| Toolbox | Symbols and shortcuts |
| --- | --- |
| DFD | `E` external entity, `P` process, `D` data store, `A` data flow |
| SFD | `S` state, `I` start state, `F` end state, `A` transition |
| PSD | `M` module, `A` call |
| Class | `C` class, `A` relationship |
| Any section | `V` select, `T` text |

Click an element to select it. Shift-click toggles its selection, and dragging a box from empty canvas selects elements whose visible centers fall inside. Hold Shift while drawing the box to extend the selection. Double-click an element to select its whole connected group. Press `Enter` on the canvas with one element selected to edit its label.

Drag selected shapes to move them. Snap to grid aligns their centers with the grid, and Line thickness applies to the whole diagram. In Properties, use Align shapes with two or more shapes or Across and Down with three or more to space them evenly. Select elements of the same type to edit their properties together. A field appears blank when its values differ.

Use Fit diagram to bring everything into view. Hold `Space` and drag the focused canvas to pan, or scroll with a trackpad. `Esc` cancels a placement or clears the selection. `Delete` removes the selection, and `Ctrl/Cmd+Z` undoes an edit. Add `Shift` to redo.

## Data flow diagrams

Place outline boxes for external entities, circles for processes, and parallel rails for data stores. Data flows can start or end on a shape or in empty space. A data store accepts attachments on its top and bottom rails.

Choose Curved to add a single bend handle. The bend follows its endpoints as they move. Drag a round endpoint along an edge to pin it, near the shape's center to choose the closest allowed attachment automatically, or away from the shape to detach it. Process outlines snap every 15°. Straight edges and rails offer snap points every 20 diagram pixels from their midpoint, with at least 20 pixels between the last snap point and a corner or rail end. Multiple arrows between the same pair can use separate attachment points.

The 120° opening at each attached end constrains the curve. If two pinned endpoints cannot form a legal curve, the editor rejects the new pin. If moving the shapes makes existing pins incompatible, the curve uses automatic positions until the pins fit again. Drag a label to move it. Reset label layout restores its automatic placement. Strokes leave transparent gaps behind overlapping words.

## State flow diagrams

Use rounded states, filled start dots, and ringed end dots. Click the same state twice with the Transition tool to draw a self-loop. Transitions attach to start and end dots automatically and meet their rims.

Enter the event and any response in the transition label. A straight transition label runs parallel to the arrow. A curved transition label follows the midpoint tangent and sits outside the bend. Drag it to reposition it. Use **Swap label side** or **Rotate label 180°** independently. Reset label layout restores both defaults.

## Program structure diagrams

Draw a straight call from parent module to child module. A call has an arrowhead at the child. If the parent is wide enough, the call starts directly above the child.

Select a call and fill in **Outgoing data** for parent to child or **Incoming data** for child to parent. Each populated field draws a short arrow with a hollow tail. Leave a field blank to hide its arrow. Enter multiple values on separate lines. The side controls place each arrow to the left or right of the call.

## UML class diagrams

Class boxes always show three compartments for the name, attributes, and methods. Enter one attribute or method per line. Keep any visibility marker, type, or method signature in the text, such as `- code : String` or `+ calculate() : Number`.

Draw a relationship between two classes, or click the same class twice for a recursive link. Choose Association, Aggregation, Composition, or Inheritance in Properties. For aggregation and composition, draw from the part to the whole. For inheritance, draw from the subclass to the superclass.

Add a relationship name, a reading-direction marker, and separate roles and multiplicities at either end. Choose a third class under Association class to link it to the relationship with a dashed line. Choose Straight or Right-angle routing. For inheritance, aggregation, or composition links approaching the same target from one side, select **Shared branch** on each connector and drag the square junction handle to move them together.

## Save, reuse, and export

The browser saves the current diagram locally. Use **Files** to keep a separate copy or move it to another browser.

- Save the full editable diagram with **Download diagram JSON**. Reopen it with **Open diagram JSON**, which replaces the current canvas.
- Save a group of elements with **Download selection JSON**. To add a saved selection or diagram to the current canvas, choose **Import and place JSON** and click where it should go.
- Use `Ctrl+C / Ctrl+V` or `Cmd+C / Cmd+V` on Mac to copy and paste editable elements. Point at the canvas to paste at the cursor.
- **Copy** puts a transparent PNG on the clipboard, and **PNG** downloads it. Select elements to export only those, or clear the selection to export the full diagram.

## Run locally

From the repository, serve the files with Python 3 and open [the local editor](http://127.0.0.1:4173/).

```sh
python3 -m http.server 4173 --bind 127.0.0.1
```

Run the tests with `node --test`. GitHub Actions runs the suite before deploying pushes to main to GitHub Pages.

To inspect a curve's legal bend area, select a curved arrow and run `diagrammerDebug(true)` in the browser console. Run `diagrammerDebug(false)` or reload to hide it.
