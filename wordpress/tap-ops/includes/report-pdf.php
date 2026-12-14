<?php
/**
 * Original Mitti inspection reports (PDF): received from the portal in small pieces and filed in the Media Library.
 *
 * The portal can't pass a large file to WordPress in one request (its host limits a request to about 4.5 MB), so the Import page sends
 * each PDF as a series of pieces of 2 MB. This file puts them back together, checks it really is a PDF, saves it under a random file
 * name in the Media Library, and returns its address. Admin only (the same key + acting-user check as every other write).
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

define( 'TAP_OPS_PDF_MAX_BYTES', 30 * 1024 * 1024 );
define( 'TAP_OPS_PDF_CHUNK_BYTES', 2 * 1024 * 1024 );

/** Folder for half-received files. Created on first use and closed to web access. */
function tap_ops_pdf_tmp_dir() {
	$up = wp_upload_dir();
	if ( ! empty( $up['error'] ) ) {
		return null;
	}
	$dir = trailingslashit( $up['basedir'] ) . 'tap-ops-tmp';
	if ( ! is_dir( $dir ) ) {
		wp_mkdir_p( $dir );
		file_put_contents( $dir . '/index.html', '' ); // phpcs:ignore
		file_put_contents( $dir . '/.htaccess', "Deny from all\n" ); // phpcs:ignore
	}
	return is_dir( $dir ) && is_writable( $dir ) ? $dir : null; // phpcs:ignore
}

/** GET /report-pdf/ready: lets the Import page check this plugin version is installed and the uploads folder can be written. */
function tap_ops_h_report_pdf_ready() {
	return array(
		'ok'         => null !== tap_ops_pdf_tmp_dir(),
		'version'    => TAP_OPS_VERSION,
		'chunkBytes' => TAP_OPS_PDF_CHUNK_BYTES,
		'maxBytes'   => TAP_OPS_PDF_MAX_BYTES,
		'postMax'    => (string) ini_get( 'post_max_size' ),
	);
}

/**
 * POST /report-pdf   { doc, upload, index, total, data }
 *   doc     the inspection's document number (MIT-0001)
 *   upload  a random id (16-32 hex characters) the same for every piece of one file
 *   index   0-based number of this piece; pieces must arrive in order
 *   total   how many pieces the file has
 *   data    this piece, base64
 * Answers { done:false } until the last piece, then { done:true, url, id }.
 */
function tap_ops_h_report_pdf( WP_REST_Request $request ) {
	$b      = tap_ops_body( $request );
	$doc    = isset( $b['doc'] ) && is_string( $b['doc'] ) ? $b['doc'] : '';
	$upload = isset( $b['upload'] ) && is_string( $b['upload'] ) ? $b['upload'] : '';
	$index  = isset( $b['index'] ) && is_int( $b['index'] ) ? $b['index'] : -1;
	$total  = isset( $b['total'] ) && is_int( $b['total'] ) ? $b['total'] : 0;
	$data   = isset( $b['data'] ) && is_string( $b['data'] ) ? $b['data'] : '';

	if ( ! preg_match( '/^MIT-\d{4,6}$/', $doc ) || ! preg_match( '/^[a-f0-9]{16,32}$/', $upload ) || $index < 0 || $total < 1 || $total > 40 || $index >= $total || '' === $data ) {
		return tap_ops_err( 400, 'bad_request', 'Invalid upload request.' );
	}
	$bytes = base64_decode( $data, true );
	if ( false === $bytes || '' === $bytes || strlen( $bytes ) > TAP_OPS_PDF_CHUNK_BYTES + 1024 ) {
		return tap_ops_err( 400, 'bad_request', 'Invalid upload piece.' );
	}
	$dir = tap_ops_pdf_tmp_dir();
	if ( null === $dir ) {
		return tap_ops_err( 500, 'uploads_unwritable', 'The WordPress uploads folder cannot be written to.' );
	}
	$tmp   = $dir . '/' . $upload . '.part';
	$state = 'tap_pdf_' . $upload;

	if ( 0 === $index ) {
		// Housekeeping: pieces abandoned more than a day ago.
		foreach ( (array) glob( $dir . '/*.part' ) as $old ) {
			if ( is_file( $old ) && filemtime( $old ) < time() - DAY_IN_SECONDS ) {
				@unlink( $old ); // phpcs:ignore
			}
		}
		@unlink( $tmp ); // phpcs:ignore
	} elseif ( (int) get_transient( $state ) !== $index || ! is_file( $tmp ) ) {
		return tap_ops_err( 409, 'out_of_order', 'Upload pieces arrived out of order; start the file again.' );
	}

	if ( false === file_put_contents( $tmp, $bytes, FILE_APPEND ) ) { // phpcs:ignore
		return tap_ops_err( 500, 'write_failed', 'Could not write the uploaded file.' );
	}
	clearstatcache( true, $tmp );
	if ( filesize( $tmp ) > TAP_OPS_PDF_MAX_BYTES ) {
		@unlink( $tmp ); // phpcs:ignore
		delete_transient( $state );
		return tap_ops_err( 413, 'too_large', 'That PDF is larger than the 30 MB limit.' );
	}

	if ( $index < $total - 1 ) {
		set_transient( $state, $index + 1, HOUR_IN_SECONDS );
		return array( 'done' => false, 'next' => $index + 1 );
	}

	// Last piece: it must really be a PDF.
	delete_transient( $state );
	$fh   = fopen( $tmp, 'rb' ); // phpcs:ignore
	$head = $fh ? fread( $fh, 5 ) : ''; // phpcs:ignore
	if ( $fh ) {
		fclose( $fh ); // phpcs:ignore
	}
	if ( '%PDF-' !== $head ) {
		@unlink( $tmp ); // phpcs:ignore
		return tap_ops_err( 415, 'not_pdf', 'That file is not a PDF.' );
	}

	$up = wp_upload_dir();
	if ( ! empty( $up['error'] ) ) {
		@unlink( $tmp ); // phpcs:ignore
		return tap_ops_err( 500, 'uploads_unwritable', 'The WordPress uploads folder cannot be written to.' );
	}
	$name = wp_unique_filename( $up['path'], 'mitti-report-' . $doc . '-' . bin2hex( random_bytes( 6 ) ) . '.pdf' );
	$dest = trailingslashit( $up['path'] ) . $name;
	if ( ! @rename( $tmp, $dest ) ) { // phpcs:ignore
		if ( ! @copy( $tmp, $dest ) ) { // phpcs:ignore
			@unlink( $tmp ); // phpcs:ignore
			return tap_ops_err( 500, 'write_failed', 'Could not save the PDF.' );
		}
		@unlink( $tmp ); // phpcs:ignore
	}
	@chmod( $dest, 0644 ); // phpcs:ignore

	$att = wp_insert_attachment(
		array(
			'post_mime_type' => 'application/pdf',
			'post_title'     => 'Original Mitti report ' . $doc,
			'post_content'   => '',
			'post_status'    => 'inherit',
			'guid'           => trailingslashit( $up['url'] ) . $name,
		),
		$dest
	);
	if ( is_wp_error( $att ) || ! $att ) {
		@unlink( $dest ); // phpcs:ignore
		return tap_ops_err( 500, 'media_failed', 'The PDF was saved but could not be added to the Media Library.' );
	}
	return array(
		'done' => true,
		'id'   => (int) $att,
		'url'  => (string) wp_get_attachment_url( $att ),
	);
}
