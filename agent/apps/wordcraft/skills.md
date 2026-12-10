## Read the document
slug: read-the-document
summary: Read every paragraph of the document with its number and style.
keywords: read, show, what is in, document, text, content, what does it say, word document
tools: desktop.open_app, wordcraft.get_text

When: the user asks what is in the document, or before editing a paragraph.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.get_text
Check: the result lists each paragraph with its index, style and text.
Gotchas: the index is the paragraph number wordcraft.insert_text takes as after=; the read reflects the live document, so it is fresh right after an edit.

## Type a paragraph
slug: type-a-paragraph
summary: Type a new paragraph at the end of the document, or after a paragraph number.
keywords: type, write, add, insert, paragraph, line, text, append, put in the document
tools: desktop.open_app, wordcraft.insert_text

When: the user wants text written or added to the document.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.insert_text text=Agenda for Monday
Check: wordcraft.get_text shows the new paragraph.
Gotchas: change text= to the user's words; each call types one paragraph, so call it once per line; with no after= it goes at the end of the document.

## Insert a line after a paragraph
slug: insert-a-line-after-a-paragraph
summary: Type a new paragraph right after the paragraph with a given text.
keywords: after, below, right after, under, following, between, insert after, not at the end
tools: desktop.open_app, wordcraft.insert_after

When: the user wants a line placed after a specific paragraph, named by its text.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.insert_after text=Printer booked after=Venue confirmed
Check: wordcraft.get_text shows the new line right after that paragraph.
Gotchas: after= is the text of the paragraph to put it after (the start of the paragraph is enough); wordcraft.get_text shows the paragraphs.

## Make a heading
slug: make-a-heading
summary: Make a paragraph a heading of level 1 to 6.
keywords: heading, title, subheading, level, top heading, section heading
tools: desktop.open_app, wordcraft.set_heading

When: the user wants a line to be a heading or title, or to change its heading level.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.set_heading level=1
Check: wordcraft.get_text shows the paragraph with a Heading style.
Gotchas: with no text= it changes the paragraph just typed, so type the heading with wordcraft.insert_text first; text= names another paragraph by its text.

## Find and replace
slug: find-and-replace
summary: Replace a phrase everywhere in the document, or only its first match.
keywords: find, replace, find and replace, change every, swap, instead, reword, rename word
tools: desktop.open_app, wordcraft.find_replace

When: the user wants a word or phrase changed to another in the document.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.find_replace find=pending replace=approved
Check: the result counts the replacements.
Gotchas: it only changes text already in the document; if the user gave you a sentence to type first, type it with wordcraft.insert_text before replacing; limit=1 changes only the first match.

## Bold the selection
slug: bold-the-selection
summary: Bold the selected text, or the whole paragraph at the cursor.
keywords: bold, emphasize, make bold, stand out, strong
tools: desktop.open_app, wordcraft.bold_selection

When: the user wants the selected text, or the line just typed, made bold.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.bold_selection
Check: the result says bold is on.
Gotchas: with nothing selected it bolds the paragraph at the cursor, which is the line just typed; type the line with wordcraft.insert_text first.

## Start a new document
slug: start-a-new-document
summary: Start a new, empty document; the open one is closed.
keywords: new document, start over, blank document, fresh document, from scratch
tools: desktop.open_app, wordcraft.new

When: the user wants to start over with a blank document.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.new title=Field trip
Check: wordcraft.get_text shows an empty document.
Gotchas: the open document is closed without saving, so offer wordcraft.save first if it has work worth keeping; title= is optional.

## Make a list
slug: make-a-list
summary: Make the paragraphs from one line to another a bulleted or numbered list.
keywords: list, bullets, bulleted, numbered, checklist, steps, points
tools: desktop.open_app, wordcraft.make_list

When: the user wants lines as a bullet list or a numbered list.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.make_list kind=number from_text=pack the tent to_text=lock the car
Check: wordcraft.get_text shows the lines with a list style.
Gotchas: type every line with wordcraft.insert_text first; from_text= and to_text= are the first and last lines' text.

## Delete a section
slug: delete-a-section
summary: Delete the paragraphs from one line to another, inclusive.
keywords: delete, remove, cut, drop section, get rid of, erase lines
tools: desktop.open_app, wordcraft.delete_section

When: the user wants a section, a heading and its lines, removed.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.delete_section from_text=Draft budget to_text=Ask finance
Check: the result lists the paragraphs left.
Gotchas: this deletes text; from_text= and to_text= are the first and last lines to delete (to_text= omitted deletes one line).

## Move a section
slug: move-a-section
summary: Move the paragraphs from one line to another above a line, or to the top.
keywords: move, reorder, to the top, above, before, rearrange, swap sections
tools: desktop.open_app, wordcraft.move_section

When: the user wants a section, a heading and its lines, put somewhere else.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.move_section from_text=Lunch options to_text=Book a table before_text=Morning talks
Check: the result lists the paragraphs in their new order.
Gotchas: omit before_text= to move the section to the top of the document; to_text= omitted moves one line.

## Save the document to Files
slug: save-the-document-to-files
summary: Save a copy of the document to Files as .docx, .odt, .rtf, .md, .txt or .pdf.
keywords: save, export, copy to files, keep, markdown, docx, pdf, write to files
tools: desktop.open_app, wordcraft.save

When: the user wants the document kept as a file in Files.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.save path=/letters/thanks.docx
Check: the result names the path written.
Gotchas: the extension picks the format (.md is markdown, .docx a Word file); if the path exists, pass overwrite=true only when the user wants it replaced.

## Open a document from Files
slug: open-a-document-from-files
summary: Open a document from Files in WordCraft.
keywords: open, load, saved document, from files, docx, markdown, continue working
tools: desktop.open_app, wordcraft.open

When: the user wants a saved document opened in WordCraft.
Steps:
1. call_tool tool=desktop.open_app app=wordcraft
2. call_tool tool=wordcraft.open path=/letters/thanks.docx
Check: wordcraft.get_text shows the document's paragraphs.
Gotchas: change path= to the Files path (files.find locates it); WordCraft opens .docx, .doc, .odt, .rtf, .html, .md, .tex and .txt.
